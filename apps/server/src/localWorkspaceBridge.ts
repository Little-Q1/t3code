/* @effect-diagnostics nodeBuiltinImport:off globalDate:off */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "./auth/http.ts";
import * as ServerConfig from "./config.ts";
import { requestUrl } from "./requestUrl.ts";

const MAX_FILES_PER_REQUEST = 300;
const MAX_SINGLE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_SCAN_FILES = 1200;

const ALL_PROVIDER_DRIVERS = ["antigravity", "claudeAgent", "codex"] as const;
type ManagedProviderDriver = (typeof ALL_PROVIDER_DRIVERS)[number];
const DEFAULT_MEMBER_PROVIDERS: ReadonlyArray<ManagedProviderDriver> = ["antigravity"];

function sanitizeAllowedProviders(raw: unknown): ManagedProviderDriver[] | null {
  if (!Array.isArray(raw)) return null;
  const set = new Set<ManagedProviderDriver>();
  for (const item of raw) {
    if (
      item === "antigravity" ||
      item === "claudeAgent" ||
      item === "codex"
    ) {
      set.add(item);
    }
  }
  return set.size > 0 ? Array.from(set) : null;
}

function resolveUserAllowedProviders(
  username: string | null,
  isAdmin: boolean,
  meta: UserMetaRecord | undefined,
): ReadonlyArray<ManagedProviderDriver> {
  if (isAdmin || !username) {
    return ALL_PROVIDER_DRIVERS;
  }
  return sanitizeAllowedProviders(meta?.allowedProviders) ?? DEFAULT_MEMBER_PROVIDERS;
}

function ensurePersonalWorkspaceDir(baseDir: string, spaceId: string): string {
  const root = resolveWorkspacesBase(baseDir);
  const safeSpace = sanitizeId(spaceId, "default-space");
  const target = path.resolve(root, safeSpace);
  const expectedPrefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (!target.startsWith(expectedPrefix)) {
    throw new Error("Invalid personal workspace path");
  }
  fs.mkdirSync(target, { recursive: true });
  return target;
}

const IGNORED_SEGMENTS = new Set([
  ".git",
  "node_modules",
  ".next",
  ".nuxt",
  "dist",
  "build",
  ".turbo",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  ".DS_Store",
]);

function sanitizeId(raw: unknown, fallback: string): string {
  const str = typeof raw === "string" ? raw.trim() : "";
  const cleaned = str.replace(/[^a-zA-Z0-9_-]+/g, "").slice(0, 48);
  return cleaned.length >= 3 ? cleaned : fallback;
}

function resolveProxyUser(request: HttpServerRequest.HttpServerRequest): string | null {
  const raw = request.headers["x-remote-user"];
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]+/g, "").slice(0, 40);
  return cleaned.length > 0 ? cleaned : null;
}

function getAdminUsername(): string {
  return (process.env.T3CODE_ADMIN_USER || "littleq").trim().toLowerCase();
}

function getHtpasswdFilePath(): string {
  return (process.env.T3CODE_HTPASSWD_FILE || "/etc/nginx/.htpasswd_littleq").trim();
}

function resolveEffectiveSpaceId(
  request: HttpServerRequest.HttpServerRequest,
  requestedSpaceId: unknown,
): { readonly spaceId: string; readonly username: string | null; readonly isAdmin: boolean } {
  const username = resolveProxyUser(request);
  const adminUser = getAdminUsername();
  if (username) {
    const safeUser = username.replace(/[^a-zA-Z0-9_-]+/g, "_");
    return {
      spaceId: `user_${safeUser}`,
      username,
      isAdmin: username.toLowerCase() === adminUser,
    };
  }
  return {
    spaceId: sanitizeId(requestedSpaceId, "default-space"),
    username: null,
    isAdmin: false,
  };
}

function sanitizeFolderSlug(raw: unknown): string {
  const str = typeof raw === "string" ? raw.trim() : "";
  if (!str) return "workspace";
  const ascii = str
    .normalize("NFKC")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const hash = crypto.createHash("sha256").update(str).digest("hex").slice(0, 6);
  return ascii ? `${ascii}-${hash}` : `folder-${hash}`;
}

function normalizeRelativeFilePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.replaceAll("\\", "/").replace(/^\/+/, "").trim();
  if (!normalized || normalized.includes("\0") || normalized.length > 512) return null;
  const parts = normalized.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  return parts.join("/");
}

function resolveWorkspacesBase(baseDir: string): string {
  return path.resolve(baseDir, "agent-workspaces");
}

function resolveSafeWorkspaceDir(baseDir: string, spaceId: string, folderName?: string): string {
  const root = resolveWorkspacesBase(baseDir);
  const safeSpace = sanitizeId(spaceId, "default-space");
  const safeFolder = sanitizeFolderSlug(folderName);
  const target = path.resolve(root, safeSpace, safeFolder);
  const expectedPrefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (!target.startsWith(expectedPrefix)) {
    throw new Error("Invalid workspace path");
  }
  return target;
}

function resolveSafeFileInside(workspaceDir: string, relPath: string): string {
  const safeRel = normalizeRelativeFilePath(relPath);
  if (!safeRel) throw new Error(`Invalid relative path: ${relPath}`);
  const full = path.resolve(workspaceDir, safeRel);
  const prefix = workspaceDir.endsWith(path.sep) ? workspaceDir : `${workspaceDir}${path.sep}`;
  if (!full.startsWith(prefix)) {
    throw new Error(`Path escapes workspace: ${relPath}`);
  }
  return full;
}

interface ManifestEntry {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
}

function scanWorkspaceManifest(workspaceDir: string): ManifestEntry[] {
  if (!fs.existsSync(workspaceDir)) return [];
  const results: ManifestEntry[] = [];

  const walk = (currentDir: string, prefix: string) => {
    if (results.length >= MAX_TOTAL_SCAN_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= MAX_TOTAL_SCAN_FILES) break;
      if (IGNORED_SEGMENTS.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          if (stat.size > MAX_SINGLE_FILE_BYTES) continue;
          const buf = fs.readFileSync(full);
          const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
          results.push({
            path: rel,
            size: stat.size,
            mtimeMs: Math.round(stat.mtimeMs),
            sha256,
          });
        } catch {
          // skip unreadable file
        }
      }
    }
  };

  walk(workspaceDir, "");
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

interface SpaceOwnershipStore {
  spaces: Record<string, string[]>;
}

function ownershipStorePath(baseDir: string): string {
  return path.resolve(baseDir, "userdata", "space-ownership.json");
}

function readOwnershipStore(baseDir: string): SpaceOwnershipStore {
  const filePath = ownershipStorePath(baseDir);
  try {
    if (!fs.existsSync(filePath)) return { spaces: {} };
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<SpaceOwnershipStore>;
    return { spaces: parsed.spaces && typeof parsed.spaces === "object" ? parsed.spaces : {} };
  } catch {
    return { spaces: {} };
  }
}

function writeOwnershipStore(baseDir: string, store: SpaceOwnershipStore): void {
  const filePath = ownershipStorePath(baseDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(store, null, 2), "utf8");
}

const authenticateOperate = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(AuthOrchestrationOperateScope)) {
    return yield* failEnvironmentScopeRequired(AuthOrchestrationOperateScope);
  }
  return session;
});

const catchAuthErrors = <E, R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  effect.pipe(
    Effect.catch((err) => {
      if (
        err !== null &&
        typeof err === "object" &&
        "_tag" in err &&
        (err._tag === "EnvironmentAuthInvalidError" ||
          err._tag === "EnvironmentInternalError" ||
          err._tag === "EnvironmentScopeRequiredError")
      ) {
        return HttpServerRespondable.toResponse(
          err as unknown as HttpServerRespondable.Respondable,
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      return HttpServerResponse.json({ ok: false, error: message }, { status: 400 }).pipe(
        Effect.orElseSucceed(() => HttpServerResponse.text(message, { status: 400 })),
      );
    }),
  );

function deleteWorkspaceFiles(workspaceRoot: string, deletePaths: ReadonlyArray<string>): number {
  let deletedCount = 0;
  for (const rel of deletePaths) {
    try {
      const full = resolveSafeFileInside(workspaceRoot, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        fs.rmSync(full, { force: true });
        deletedCount += 1;
      }
    } catch {
      // ignore invalid path
    }
  }
  return deletedCount;
}

function readWorkspaceFiles(
  workspaceRoot: string,
  paths: ReadonlyArray<string>,
): Array<{ readonly path: string; readonly contentBase64: string; readonly size: number }> {
  const out: Array<{ readonly path: string; readonly contentBase64: string; readonly size: number }> = [];
  for (const rel of paths) {
    try {
      const safeRel = normalizeRelativeFilePath(rel);
      if (!safeRel) continue;
      const full = resolveSafeFileInside(workspaceRoot, safeRel);
      if (!fs.existsSync(full)) continue;
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > MAX_SINGLE_FILE_BYTES) continue;
      const buf = fs.readFileSync(full);
      out.push({
        path: safeRel,
        contentBase64: buf.toString("base64"),
        size: buf.byteLength,
      });
    } catch {
      // skip
    }
  }
  return out;
}

const meRoute = HttpRouter.add(
  "GET",
  "/api/local-workspace/me",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = requestUrl(request);
      const querySpaceId = Option.isSome(url) ? url.value.searchParams.get("spaceId") : null;
      const identity = resolveEffectiveSpaceId(request, querySpaceId);
      const store = readOwnershipStore(config.baseDir);
      const threadIds = store.spaces[identity.spaceId] ?? [];
      const pendingCount = identity.isAdmin ? readPendingRegistrations(config.baseDir).length : 0;
      const metaStore = readUserMetaStore(config.baseDir);
      const userMeta = identity.username ? metaStore.users[identity.username] : undefined;
      const allowedProviders = resolveUserAllowedProviders(
        identity.username,
        identity.isAdmin,
        userMeta,
      );
      const personalWorkspaceRoot = identity.username
        ? ensurePersonalWorkspaceDir(config.baseDir, identity.spaceId)
        : null;
      return yield* HttpServerResponse.json({
        ok: true,
        username: identity.username,
        spaceId: identity.spaceId,
        isAdmin: identity.isAdmin,
        pendingCount,
        threadIds,
        personalWorkspaceRoot,
        allowedProviders,
      });
    }),
  ),
);

const ensureSpaceRoute = HttpRouter.add(
  "POST",
  "/api/local-workspace/ensure-space",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = (yield* request.json) as {
        readonly spaceId?: string;
        readonly folderName?: string;
      };
      const { spaceId: safeSpace } = resolveEffectiveSpaceId(request, body?.spaceId);
      const workspaceRoot = resolveSafeWorkspaceDir(config.baseDir, safeSpace, body?.folderName);
      fs.mkdirSync(workspaceRoot, { recursive: true });
      return yield* HttpServerResponse.json({
        ok: true,
        spaceId: safeSpace,
        workspaceRoot,
      });
    }),
  ),
);

const syncUpRoute = HttpRouter.add(
  "POST",
  "/api/local-workspace/sync-up",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = (yield* request.json) as {
        readonly spaceId?: string;
        readonly folderName?: string;
        readonly files?: ReadonlyArray<{
          readonly path: string;
          readonly contentBase64: string;
        }>;
        readonly deletePaths?: ReadonlyArray<string>;
      };

      const { spaceId: safeSpace } = resolveEffectiveSpaceId(request, body?.spaceId);
      const workspaceRoot = resolveSafeWorkspaceDir(config.baseDir, safeSpace, body?.folderName);
      fs.mkdirSync(workspaceRoot, { recursive: true });

      const files = Array.isArray(body?.files) ? body.files : [];
      if (files.length > MAX_FILES_PER_REQUEST) {
        return yield* HttpServerResponse.json(
          { ok: false, error: `单批最多上传 ${MAX_FILES_PER_REQUEST} 个文件` },
          { status: 400 },
        );
      }

      let writtenCount = 0;
      for (const item of files) {
        if (!item || typeof item.path !== "string" || typeof item.contentBase64 !== "string") {
          continue;
        }
        const full = resolveSafeFileInside(workspaceRoot, item.path);
        const buf = Buffer.from(item.contentBase64, "base64");
        if (buf.byteLength > MAX_SINGLE_FILE_BYTES) continue;
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, buf);
        writtenCount += 1;
      }

      const deletePaths = Array.isArray(body?.deletePaths) ? body.deletePaths : [];
      const deletedCount = deleteWorkspaceFiles(workspaceRoot, deletePaths);

      return yield* HttpServerResponse.json({
        ok: true,
        spaceId: safeSpace,
        workspaceRoot,
        writtenCount,
        deletedCount,
      });
    }),
  ),
);

const manifestRoute = HttpRouter.add(
  "GET",
  "/api/local-workspace/manifest",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = requestUrl(request);
      if (Option.isNone(url)) {
        return HttpServerResponse.text("Bad Request", { status: 400 });
      }
      const { spaceId } = resolveEffectiveSpaceId(request, url.value.searchParams.get("spaceId"));
      const folderName = url.value.searchParams.get("folderName") ?? "workspace";
      const workspaceRoot = resolveSafeWorkspaceDir(config.baseDir, spaceId, folderName);
      const files = scanWorkspaceManifest(workspaceRoot);
      return yield* HttpServerResponse.json({
        ok: true,
        spaceId,
        workspaceRoot,
        files,
      });
    }),
  ),
);

const pullFilesRoute = HttpRouter.add(
  "POST",
  "/api/local-workspace/pull-files",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = (yield* request.json) as {
        readonly spaceId?: string;
        readonly folderName?: string;
        readonly paths?: ReadonlyArray<string>;
      };
      const { spaceId: safeSpace } = resolveEffectiveSpaceId(request, body?.spaceId);
      const workspaceRoot = resolveSafeWorkspaceDir(config.baseDir, safeSpace, body?.folderName);
      const paths = Array.isArray(body?.paths) ? body.paths.slice(0, MAX_FILES_PER_REQUEST) : [];
      const out = readWorkspaceFiles(workspaceRoot, paths);

      return yield* HttpServerResponse.json({
        ok: true,
        spaceId: safeSpace,
        workspaceRoot,
        files: out,
      });
    }),
  ),
);

const getSpaceThreadsRoute = HttpRouter.add(
  "GET",
  "/api/local-workspace/space-threads",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = requestUrl(request);
      if (Option.isNone(url)) {
        return HttpServerResponse.text("Bad Request", { status: 400 });
      }
      const { spaceId } = resolveEffectiveSpaceId(request, url.value.searchParams.get("spaceId"));
      const store = readOwnershipStore(config.baseDir);
      const threadIds = store.spaces[spaceId] ?? [];
      return yield* HttpServerResponse.json({ ok: true, spaceId, threadIds });
    }),
  ),
);

const registerSpaceThreadsRoute = HttpRouter.add(
  "POST",
  "/api/local-workspace/space-threads",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = (yield* request.json) as {
        readonly spaceId?: string;
        readonly threadIds?: ReadonlyArray<string>;
      };
      const { spaceId } = resolveEffectiveSpaceId(request, body?.spaceId);
      const incoming = Array.isArray(body?.threadIds)
        ? body.threadIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : [];
      const store = readOwnershipStore(config.baseDir);
      const merged = Array.from(new Set([...(store.spaces[spaceId] ?? []), ...incoming]));
      store.spaces[spaceId] = merged;
      writeOwnershipStore(config.baseDir, store);
      return yield* HttpServerResponse.json({ ok: true, spaceId, threadIds: merged });
    }),
  ),
);

interface UserMetaRecord {
  readonly note?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly allowedProviders?: ReadonlyArray<ManagedProviderDriver>;
}

interface UserMetaStore {
  users: Record<string, UserMetaRecord>;
}

function userMetaStorePath(baseDir: string): string {
  return path.resolve(baseDir, "userdata", "registered-users-meta.json");
}

function readUserMetaStore(baseDir: string): UserMetaStore {
  const filePath = userMetaStorePath(baseDir);
  try {
    if (!fs.existsSync(filePath)) return { users: {} };
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<UserMetaStore>;
    return { users: parsed.users && typeof parsed.users === "object" ? parsed.users : {} };
  } catch {
    return { users: {} };
  }
}

function writeUserMetaStore(baseDir: string, store: UserMetaStore): void {
  const filePath = userMetaStorePath(baseDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(store, null, 2), "utf8");
}

function readHtpasswdLines(filePath: string): Array<{ readonly username: string; readonly line: string }> {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8");
  const out: Array<{ readonly username: string; readonly line: string }> = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    out.push({ username: line.slice(0, colon), line });
  }
  return out;
}

function writeHtpasswdAtomic(filePath: string, lines: ReadonlyArray<string>): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, lines.length > 0 ? `${lines.join("\n")}\n` : "", { mode: 0o644 });
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o644);
  } catch {
    // ignore on non-posix
  }
}

function hashPasswordSha512(password: string): string {
  try {
    return execFileSync("openssl", ["passwd", "-6", "-stdin"], {
      input: `${password}\n`,
      encoding: "utf8",
      windowsHide: true,
    }).trim();
  } catch {
    const hash = crypto.createHash("sha1").update(password).digest("base64");
    return `{SHA}${hash}`;
  }
}

function listRegisteredUsers(baseDir: string): Array<{
  readonly username: string;
  readonly isAdmin: boolean;
  readonly note: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly threadCount: number;
  readonly allowedProviders: ReadonlyArray<ManagedProviderDriver>;
}> {
  const filePath = getHtpasswdFilePath();
  const entries = readHtpasswdLines(filePath);
  const ownership = readOwnershipStore(baseDir);
  const metaStore = readUserMetaStore(baseDir);
  const adminUser = getAdminUsername();

  return entries.map(({ username }) => {
    const safeSpace = `user_${username.replace(/[^a-zA-Z0-9_-]+/g, "_")}`;
    const meta = metaStore.users[username] ?? {};
    const isAdmin = username.toLowerCase() === adminUser;
    return {
      username,
      isAdmin,
      note: typeof meta.note === "string" ? meta.note : "",
      createdAt: typeof meta.createdAt === "string" ? meta.createdAt : null,
      updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : null,
      threadCount: (ownership.spaces[safeSpace] ?? []).length,
      allowedProviders: resolveUserAllowedProviders(username, isAdmin, meta),
    };
  });
}

function upsertRegisteredUser(
  baseDir: string,
  input: { readonly username: string; readonly password?: string; readonly note?: string },
): { readonly ok: true; readonly created: boolean } | { readonly ok: false; readonly error: string } {
  const username = input.username.trim();
  if (!/^[a-zA-Z0-9._-]{2,32}$/.test(username)) {
    return { ok: false, error: "用户名仅支持 2-32 位字母、数字、点、下划线或短横线" };
  }
  const filePath = getHtpasswdFilePath();
  const entries = readHtpasswdLines(filePath);
  const existingIdx = entries.findIndex((e) => e.username === username);
  const created = existingIdx === -1;

  const password = typeof input.password === "string" ? input.password : "";
  if (created && password.length < 4) {
    return { ok: false, error: "新建账号密码长度不能少于 4 位" };
  }
  if (!created && password.length > 0 && password.length < 4) {
    return { ok: false, error: "新密码长度不能少于 4 位" };
  }

  const nextLines = entries.map((e) => e.line);
  if (password.length >= 4) {
    const hashed = hashPasswordSha512(password);
    const newLine = `${username}:${hashed}`;
    if (existingIdx >= 0) {
      nextLines[existingIdx] = newLine;
    } else {
      nextLines.push(newLine);
    }
    writeHtpasswdAtomic(filePath, nextLines);
  }

  const metaStore = readUserMetaStore(baseDir);
  const now = new Date().toISOString();
  const prev = metaStore.users[username] ?? {};
  metaStore.users[username] = {
    note: typeof input.note === "string" ? input.note.trim().slice(0, 80) : (prev.note ?? ""),
    createdAt: prev.createdAt ?? now,
    updatedAt: now,
    ...(prev.allowedProviders ? { allowedProviders: prev.allowedProviders } : {}),
  };
  writeUserMetaStore(baseDir, metaStore);
  return { ok: true, created };
}

function deleteRegisteredUser(
  baseDir: string,
  usernameRaw: string,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const username = usernameRaw.trim();
  if (!username) return { ok: false, error: "请指定要删除的用户名" };
  if (username.toLowerCase() === getAdminUsername()) {
    return { ok: false, error: "无法删除超级管理员账号" };
  }
  const filePath = getHtpasswdFilePath();
  const entries = readHtpasswdLines(filePath);
  const filtered = entries.filter((e) => e.username !== username).map((e) => e.line);
  if (filtered.length === entries.length) {
    return { ok: false, error: `账号 ${username} 不存在` };
  }
  writeHtpasswdAtomic(filePath, filtered);
  const metaStore = readUserMetaStore(baseDir);
  delete metaStore.users[username];
  writeUserMetaStore(baseDir, metaStore);
  return { ok: true };
}

interface PendingRegistrationRecord {
  readonly username: string;
  readonly passwordHash: string;
  readonly note: string;
  readonly ip?: string;
  readonly requestedAt: string;
}

interface PendingRegistrationsStore {
  pending: PendingRegistrationRecord[];
}

function pendingStorePath(baseDir: string): string {
  return path.resolve(baseDir, "userdata", "pending-registrations.json");
}

function readPendingRegistrations(baseDir: string): PendingRegistrationRecord[] {
  const filePath = pendingStorePath(baseDir);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PendingRegistrationsStore>;
    if (!Array.isArray(parsed.pending)) return [];
    return parsed.pending.filter(
      (item): item is PendingRegistrationRecord =>
        item !== null &&
        typeof item === "object" &&
        typeof item.username === "string" &&
        typeof item.passwordHash === "string",
    );
  } catch {
    return [];
  }
}

function writePendingRegistrations(
  baseDir: string,
  pending: ReadonlyArray<PendingRegistrationRecord>,
): void {
  const filePath = pendingStorePath(baseDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ pending }, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

function listPublicPendingRegistrations(baseDir: string): Array<{
  readonly username: string;
  readonly note: string;
  readonly ip: string;
  readonly requestedAt: string;
}> {
  return readPendingRegistrations(baseDir).map((item) => ({
    username: item.username,
    note: typeof item.note === "string" ? item.note : "",
    ip: typeof item.ip === "string" ? item.ip : "",
    requestedAt: typeof item.requestedAt === "string" ? item.requestedAt : "",
  }));
}

function reviewPendingRegistration(
  baseDir: string,
  usernameRaw: string,
  action: "approve" | "reject",
): { readonly ok: true; readonly username: string; readonly action: "approve" | "reject" } | { readonly ok: false; readonly error: string } {
  const username = usernameRaw.trim();
  const pending = readPendingRegistrations(baseDir);
  const target = pending.find((item) => item.username === username);
  if (!target) {
    return { ok: false, error: `未找到「${username}」的待审核申请` };
  }

  if (action === "approve") {
    if (!/^[a-zA-Z0-9._-]{2,32}$/.test(target.username)) {
      return { ok: false, error: "申请用户名格式无效" };
    }
    const filePath = getHtpasswdFilePath();
    const entries = readHtpasswdLines(filePath);
    const nextLines = entries
      .filter((e) => e.username !== target.username)
      .map((e) => e.line);
    nextLines.push(`${target.username}:${target.passwordHash}`);
    writeHtpasswdAtomic(filePath, nextLines);

    const metaStore = readUserMetaStore(baseDir);
    const now = new Date().toISOString();
    metaStore.users[target.username] = {
      note: (target.note || "").trim().slice(0, 80),
      createdAt: target.requestedAt || now,
      updatedAt: now,
    };
    writeUserMetaStore(baseDir, metaStore);
  }

  const remaining = pending.filter((item) => item.username !== username);
  writePendingRegistrations(baseDir, remaining);
  return { ok: true, username, action };
}

const adminListUsersRoute = HttpRouter.add(
  "GET",
  "/api/local-workspace/admin/users",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const identity = resolveEffectiveSpaceId(request, null);
      if (!identity.isAdmin) {
        return yield* HttpServerResponse.json(
          { ok: false, error: "仅管理员账号有权访问后台成员管理" },
          { status: 403 },
        );
      }
      return yield* HttpServerResponse.json({
        ok: true,
        adminUser: identity.username,
        pending: listPublicPendingRegistrations(config.baseDir),
        users: listRegisteredUsers(config.baseDir),
      });
    }),
  ),
);

const adminReviewRegistrationRoute = HttpRouter.add(
  "POST",
  "/api/local-workspace/admin/registrations/review",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const identity = resolveEffectiveSpaceId(request, null);
      if (!identity.isAdmin) {
        return yield* HttpServerResponse.json(
          { ok: false, error: "仅管理员账号有权审核注册申请" },
          { status: 403 },
        );
      }
      const body = (yield* request.json) as {
        readonly username?: string;
        readonly action?: string;
      };
      const action = body?.action === "approve" || body?.action === "reject" ? body.action : null;
      if (!action || typeof body?.username !== "string") {
        return yield* HttpServerResponse.json(
          { ok: false, error: "请提供有效的用户名与审核动作" },
          { status: 400 },
        );
      }
      const result = reviewPendingRegistration(config.baseDir, body.username, action);
      if (!result.ok) {
        return yield* HttpServerResponse.json(result, { status: 400 });
      }
      return yield* HttpServerResponse.json({
        ok: true,
        action,
        username: result.username,
        pending: listPublicPendingRegistrations(config.baseDir),
        users: listRegisteredUsers(config.baseDir),
      });
    }),
  ),
);

const adminUpsertUserRoute = HttpRouter.add(
  "POST",
  "/api/local-workspace/admin/users",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const identity = resolveEffectiveSpaceId(request, null);
      if (!identity.isAdmin) {
        return yield* HttpServerResponse.json(
          { ok: false, error: "仅管理员账号有权注册或修改成员账号" },
          { status: 403 },
        );
      }
      const body = (yield* request.json) as {
        readonly username?: string;
        readonly password?: string;
        readonly note?: string;
      };
      const result = upsertRegisteredUser(config.baseDir, {
        username: typeof body?.username === "string" ? body.username : "",
        ...(typeof body?.password === "string" ? { password: body.password } : {}),
        ...(typeof body?.note === "string" ? { note: body.note } : {}),
      });
      if (!result.ok) {
        return yield* HttpServerResponse.json(result, { status: 400 });
      }
      return yield* HttpServerResponse.json({
        ok: true,
        created: result.created,
        users: listRegisteredUsers(config.baseDir),
      });
    }),
  ),
);

const adminDeleteUserRoute = HttpRouter.add(
  "POST",
  "/api/local-workspace/admin/users/delete",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const identity = resolveEffectiveSpaceId(request, null);
      if (!identity.isAdmin) {
        return yield* HttpServerResponse.json(
          { ok: false, error: "仅管理员账号有权删除成员账号" },
          { status: 403 },
        );
      }
      const body = (yield* request.json) as { readonly username?: string };
      const result = deleteRegisteredUser(
        config.baseDir,
        typeof body?.username === "string" ? body.username : "",
      );
      if (!result.ok) {
        return yield* HttpServerResponse.json(result, { status: 400 });
      }
      return yield* HttpServerResponse.json({
        ok: true,
        users: listRegisteredUsers(config.baseDir),
      });
    }),
  ),
);

function updateUserAllowedProviders(
  baseDir: string,
  usernameRaw: string,
  allowedRaw: unknown,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const username = usernameRaw.trim();
  if (!username) return { ok: false, error: "请指定用户名" };
  if (username.toLowerCase() === getAdminUsername()) {
    return { ok: false, error: "超级管理员始终拥有全部引擎权限" };
  }
  const entries = readHtpasswdLines(getHtpasswdFilePath());
  if (!entries.some((e) => e.username === username)) {
    return { ok: false, error: `账号 ${username} 不存在` };
  }
  const parsed = sanitizeAllowedProviders(allowedRaw);
  if (!parsed || parsed.length === 0) {
    return { ok: false, error: "至少需要为该账号保留一个可用引擎" };
  }
  const metaStore = readUserMetaStore(baseDir);
  const prev = metaStore.users[username] ?? {};
  const now = new Date().toISOString();
  metaStore.users[username] = {
    ...prev,
    createdAt: prev.createdAt ?? now,
    updatedAt: now,
    allowedProviders: parsed,
  };
  writeUserMetaStore(baseDir, metaStore);
  return { ok: true };
}

const adminUpdateUserPermissionsRoute = HttpRouter.add(
  "POST",
  "/api/local-workspace/admin/users/permissions",
  catchAuthErrors(
    Effect.gen(function* () {
      yield* authenticateOperate();
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const identity = resolveEffectiveSpaceId(request, null);
      if (!identity.isAdmin) {
        return yield* HttpServerResponse.json(
          { ok: false, error: "仅管理员账号有权调整成员引擎权限" },
          { status: 403 },
        );
      }
      const body = (yield* request.json) as {
        readonly username?: string;
        readonly allowedProviders?: ReadonlyArray<string>;
      };
      const result = updateUserAllowedProviders(
        config.baseDir,
        typeof body?.username === "string" ? body.username : "",
        body?.allowedProviders,
      );
      if (!result.ok) {
        return yield* HttpServerResponse.json(result, { status: 400 });
      }
      return yield* HttpServerResponse.json({
        ok: true,
        users: listRegisteredUsers(config.baseDir),
      });
    }),
  ),
);

export const layer = Layer.mergeAll(
  meRoute,
  ensureSpaceRoute,
  syncUpRoute,
  manifestRoute,
  pullFilesRoute,
  getSpaceThreadsRoute,
  registerSpaceThreadsRoute,
  adminListUsersRoute,
  adminReviewRegistrationRoute,
  adminUpsertUserRoute,
  adminDeleteUserRoute,
  adminUpdateUserPermissionsRoute,
);
