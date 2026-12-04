/* @effect-diagnostics nodeBuiltinImport:off */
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

function resolveEffectiveSpaceId(
  request: HttpServerRequest.HttpServerRequest,
  requestedSpaceId: unknown,
): { readonly spaceId: string; readonly username: string | null; readonly isAdmin: boolean } {
  const username = resolveProxyUser(request);
  const adminUser = (process.env.T3CODE_ADMIN_USER || "littleq").trim().toLowerCase();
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
      return yield* HttpServerResponse.json({
        ok: true,
        username: identity.username,
        spaceId: identity.spaceId,
        isAdmin: identity.isAdmin,
        threadIds,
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

export const layer = Layer.mergeAll(
  meRoute,
  ensureSpaceRoute,
  syncUpRoute,
  manifestRoute,
  pullFilesRoute,
  getSpaceThreadsRoute,
  registerSpaceThreadsRoute,
);
