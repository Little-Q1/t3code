import { useSyncExternalStore } from "react";

import { getPrivateSpaceId } from "./privateSpace";

// Lightweight File System Access API typings for strict TS compatibility
interface FSAWritableFileStream {
  write(data: BufferSource | Blob | string): Promise<void>;
  close(): Promise<void>;
}

interface FSAFileHandle {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FSAWritableFileStream>;
}

export interface FSADirectoryHandle {
  readonly kind: "directory";
  readonly name: string;
  entries(): AsyncIterableIterator<[string, FSAFileHandle | FSADirectoryHandle]>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FSADirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FSAFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  queryPermission?: (descriptor?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
}

type ShowDirectoryPickerFn = (options?: {
  id?: string;
  mode?: "read" | "readwrite";
}) => Promise<FSADirectoryHandle>;

const IGNORED_NAMES = new Set([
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

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_FILES = 600;
const BATCH_MAX_FILES = 20;
const BATCH_MAX_BYTES = 1.6 * 1024 * 1024;

const IDB_NAME = "littleq-local-folder-bridge";
const IDB_STORE = "handles";
const IDB_KEY = "active-directory-handle";
const META_STORAGE_KEY = "littleq:local-folder-meta:v1";

export interface LocalFolderBindingState {
  readonly supported: boolean;
  readonly folderName: string | null;
  readonly workspaceRoot: string | null;
  readonly hasLiveHandle: boolean;
  readonly hasSavedHandle: boolean;
  readonly busy: boolean;
  readonly statusText: string | null;
  readonly lastSyncAt: number | null;
}

interface PersistedFolderMeta {
  readonly folderName: string;
  readonly workspaceRoot: string;
}

export function isDirectoryPickerSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
      "function"
  );
}

function loadMeta(): PersistedFolderMeta | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(META_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedFolderMeta>;
    if (typeof parsed.folderName === "string" && typeof parsed.workspaceRoot === "string") {
      return { folderName: parsed.folderName, workspaceRoot: parsed.workspaceRoot };
    }
  } catch {
    // ignore
  }
  return null;
}

function saveMeta(meta: PersistedFolderMeta | null): void {
  if (typeof window === "undefined") return;
  try {
    if (meta === null) {
      window.localStorage.removeItem(META_STORAGE_KEY);
    } else {
      window.localStorage.setItem(META_STORAGE_KEY, JSON.stringify(meta));
    }
  } catch {
    // ignore
  }
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveHandleToIdb(handle: FSADirectoryHandle | null): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      if (handle === null) {
        store.delete(IDB_KEY);
      } else {
        store.put(handle, IDB_KEY);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore IDB failures
  }
}

async function loadHandleFromIdb(): Promise<FSADirectoryHandle | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openIdb();
    const handle = await new Promise<FSADirectoryHandle | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve((req.result as FSADirectoryHandle | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return handle;
  } catch {
    return null;
  }
}

let activeHandle: FSADirectoryHandle | null = null;
const initialMeta = loadMeta();
let state: LocalFolderBindingState = {
  supported: isDirectoryPickerSupported(),
  folderName: initialMeta?.folderName ?? null,
  workspaceRoot: initialMeta?.workspaceRoot ?? null,
  hasLiveHandle: false,
  hasSavedHandle: initialMeta !== null && isDirectoryPickerSupported(),
  busy: false,
  statusText: null,
  lastSyncAt: null,
};

const listeners = new Set<() => void>();

function updateState(patch: Partial<LocalFolderBindingState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    listener();
  }
}

export function getLocalFolderState(): LocalFolderBindingState {
  return state;
}

export function useLocalFolderState(): LocalFolderBindingState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getLocalFolderState,
    getLocalFolderState,
  );
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface ScannedLocalFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly buffer: ArrayBuffer;
}

async function scanDirectoryHandle(
  root: FSADirectoryHandle,
): Promise<{ readonly files: ScannedLocalFile[]; readonly skipped: number }> {
  const files: ScannedLocalFile[] = [];
  let skipped = 0;

  const walk = async (dir: FSADirectoryHandle, prefix: string): Promise<void> => {
    for await (const [name, entry] of dir.entries()) {
      if (files.length >= MAX_TOTAL_FILES) {
        skipped += 1;
        continue;
      }
      if (IGNORED_NAMES.has(name)) {
        continue;
      }
      const rel = prefix ? `${prefix}/${name}` : name;
      if (entry.kind === "directory") {
        await walk(entry, rel);
      } else {
        try {
          const file = await entry.getFile();
          if (file.size > MAX_FILE_BYTES) {
            skipped += 1;
            continue;
          }
          const buffer = await file.arrayBuffer();
          const sha256 = await sha256Hex(buffer);
          files.push({ path: rel, size: file.size, sha256, buffer });
        } catch {
          skipped += 1;
        }
      }
    }
  };

  await walk(root, "");
  return { files, skipped };
}

interface RemoteManifestResponse {
  readonly ok: boolean;
  readonly workspaceRoot: string;
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly size: number;
    readonly mtimeMs: number;
    readonly sha256: string;
  }>;
  readonly error?: string;
}

async function fetchRemoteManifest(
  spaceId: string,
  folderName: string,
): Promise<RemoteManifestResponse> {
  const res = await fetch(
    `/api/local-workspace/manifest?spaceId=${encodeURIComponent(spaceId)}&folderName=${encodeURIComponent(folderName)}`,
    { credentials: "include" },
  );
  const data = (await res.json()) as RemoteManifestResponse;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `获取云端目录清单失败 (${res.status})`);
  }
  return data;
}

async function ensureHandlePermission(
  handle: FSADirectoryHandle,
  mode: "read" | "readwrite",
): Promise<boolean> {
  if (handle.queryPermission) {
    const q = await handle.queryPermission({ mode });
    if (q === "granted") return true;
  }
  if (handle.requestPermission) {
    const r = await handle.requestPermission({ mode });
    return r === "granted";
  }
  return true;
}

export interface SyncUpResult {
  readonly folderName: string;
  readonly workspaceRoot: string;
  readonly uploadedCount: number;
  readonly unchangedCount: number;
  readonly deletedCount: number;
  readonly skippedCount: number;
}

async function uploadScannedFiles(
  spaceId: string,
  folderName: string,
  localFiles: ReadonlyArray<ScannedLocalFile>,
  skippedCount: number,
  pruneMissing: boolean,
): Promise<SyncUpResult> {
  const remoteManifest = await fetchRemoteManifest(spaceId, folderName);
  const remoteHashByPath = new Map(remoteManifest.files.map((f) => [f.path, f.sha256] as const));
  const localPathSet = new Set(localFiles.map((f) => f.path));

  const toUpload: ScannedLocalFile[] = [];
  let unchangedCount = 0;
  for (const file of localFiles) {
    if (remoteHashByPath.get(file.path) === file.sha256) {
      unchangedCount += 1;
    } else {
      toUpload.push(file);
    }
  }

  const deletePaths = pruneMissing
    ? remoteManifest.files.filter((f) => !localPathSet.has(f.path)).map((f) => f.path)
    : [];

  let workspaceRoot = remoteManifest.workspaceRoot;

  if (toUpload.length === 0 && deletePaths.length === 0) {
    const ensureRes = await fetch("/api/local-workspace/ensure-space", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spaceId, folderName }),
    });
    const ensureData = (await ensureRes.json()) as {
      ok?: boolean;
      workspaceRoot?: string;
      error?: string;
    };
    if (!ensureRes.ok || !ensureData.ok || !ensureData.workspaceRoot) {
      throw new Error(ensureData.error || "初始化云端工作区失败");
    }
    workspaceRoot = ensureData.workspaceRoot;
  } else {
    let cursor = 0;
    let firstBatch = true;
    while (cursor < toUpload.length || (firstBatch && deletePaths.length > 0)) {
      const batch: Array<{ path: string; contentBase64: string }> = [];
      let batchBytes = 0;
      while (cursor < toUpload.length && batch.length < BATCH_MAX_FILES) {
        const next = toUpload[cursor]!;
        if (batch.length > 0 && batchBytes + next.size > BATCH_MAX_BYTES) break;
        batch.push({ path: next.path, contentBase64: arrayBufferToBase64(next.buffer) });
        batchBytes += next.size;
        cursor += 1;
      }

      updateState({
        statusText: `正在同步到云端 (${Math.min(cursor, toUpload.length)}/${toUpload.length})...`,
      });

      const res = await fetch("/api/local-workspace/sync-up", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId,
          folderName,
          files: batch,
          deletePaths: firstBatch ? deletePaths : [],
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        workspaceRoot?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.workspaceRoot) {
        throw new Error(data.error || `同步上传失败 (${res.status})`);
      }
      workspaceRoot = data.workspaceRoot;
      firstBatch = false;
      if (cursor >= toUpload.length) break;
    }
  }

  saveMeta({ folderName, workspaceRoot });
  updateState({
    folderName,
    workspaceRoot,
    lastSyncAt: Date.now(),
    statusText: null,
  });

  return {
    folderName,
    workspaceRoot,
    uploadedCount: toUpload.length,
    unchangedCount,
    deletedCount: deletePaths.length,
    skippedCount,
  };
}

export async function pickAndBindLocalFolder(): Promise<SyncUpResult | null> {
  const picker = (window as unknown as { showDirectoryPicker?: ShowDirectoryPickerFn })
    .showDirectoryPicker;
  if (!picker) {
    throw new Error("当前浏览器不支持直接连接本地文件夹，请使用 Chrome 或 Edge");
  }

  let handle: FSADirectoryHandle;
  try {
    handle = await picker({ id: "littleq-local-workspace", mode: "readwrite" });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return null;
    }
    throw err;
  }

  activeHandle = handle;
  await saveHandleToIdb(handle);
  updateState({
    busy: true,
    hasLiveHandle: true,
    hasSavedHandle: true,
    folderName: handle.name,
    statusText: `正在扫描本地目录「${handle.name}」...`,
  });

  try {
    const { files, skipped } = await scanDirectoryHandle(handle);
    const spaceId = getPrivateSpaceId();
    return await uploadScannedFiles(spaceId, handle.name, files, skipped, true);
  } finally {
    updateState({ busy: false, statusText: null });
  }
}

export async function restoreAndPushLocalFolder(): Promise<SyncUpResult> {
  if (!activeHandle) {
    const saved = await loadHandleFromIdb();
    if (!saved) {
      throw new Error("请重新选择本地文件夹进行绑定");
    }
    const granted = await ensureHandlePermission(saved, "readwrite");
    if (!granted) {
      throw new Error("未授予本地文件夹读写权限");
    }
    activeHandle = saved;
  } else {
    const granted = await ensureHandlePermission(activeHandle, "readwrite");
    if (!granted) {
      throw new Error("未授予本地文件夹读写权限");
    }
  }

  updateState({
    busy: true,
    hasLiveHandle: true,
    statusText: `正在扫描「${activeHandle.name}」变更...`,
  });

  try {
    const { files, skipped } = await scanDirectoryHandle(activeHandle);
    const spaceId = getPrivateSpaceId();
    return await uploadScannedFiles(spaceId, activeHandle.name, files, skipped, false);
  } finally {
    updateState({ busy: false, statusText: null });
  }
}

export async function uploadFallbackFileList(fileList: FileList): Promise<SyncUpResult | null> {
  if (fileList.length === 0) return null;
  const firstRel = (fileList[0] as File & { webkitRelativePath?: string }).webkitRelativePath || "";
  const folderName = firstRel.split("/")[0] || "uploaded-folder";

  updateState({
    busy: true,
    folderName,
    statusText: `正在读取「${folderName}」文件...`,
  });

  try {
    const scanned: ScannedLocalFile[] = [];
    let skipped = 0;
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i]!;
      if (scanned.length >= MAX_TOTAL_FILES) {
        skipped += 1;
        continue;
      }
      const rawRel =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const parts = rawRel.replaceAll("\\", "/").split("/").filter(Boolean);
      const stripped = parts.length > 1 ? parts.slice(1) : parts;
      if (stripped.some((seg) => IGNORED_NAMES.has(seg))) continue;
      if (file.size > MAX_FILE_BYTES) {
        skipped += 1;
        continue;
      }
      const buffer = await file.arrayBuffer();
      const sha256 = await sha256Hex(buffer);
      scanned.push({ path: stripped.join("/"), size: file.size, sha256, buffer });
    }

    const spaceId = getPrivateSpaceId();
    return await uploadScannedFiles(spaceId, folderName, scanned, skipped, true);
  } finally {
    updateState({ busy: false, statusText: null });
  }
}

async function writeRelativeFile(
  root: FSADirectoryHandle,
  relPath: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const parts = relPath.split("/").filter(Boolean);
  if (parts.length === 0) return;
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i]!, { create: true });
  }
  const fileHandle = await dir.getFileHandle(parts[parts.length - 1]!, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(bytes);
  await writable.close();
}

export interface PullBackResult {
  readonly folderName: string;
  readonly writtenCount: number;
  readonly changedPaths: ReadonlyArray<string>;
}

export async function pullCloudChangesToLocal(): Promise<PullBackResult> {
  if (!activeHandle) {
    const saved = await loadHandleFromIdb();
    if (!saved) {
      throw new Error("请先连接本地文件夹，或重新授权已绑定的文件夹");
    }
    const granted = await ensureHandlePermission(saved, "readwrite");
    if (!granted) {
      throw new Error("浏览器未授予写入本地文件夹权限");
    }
    activeHandle = saved;
  } else {
    const granted = await ensureHandlePermission(activeHandle, "readwrite");
    if (!granted) {
      throw new Error("浏览器未授予写入本地文件夹权限");
    }
  }

  const folderName = activeHandle.name;
  const spaceId = getPrivateSpaceId();

  updateState({
    busy: true,
    hasLiveHandle: true,
    statusText: "正在比对云端 AI 修改...",
  });

  try {
    const [remoteManifest, localScan] = await Promise.all([
      fetchRemoteManifest(spaceId, folderName),
      scanDirectoryHandle(activeHandle),
    ]);
    const localHashByPath = new Map(localScan.files.map((f) => [f.path, f.sha256] as const));

    const changedPaths = remoteManifest.files
      .filter((rf) => localHashByPath.get(rf.path) !== rf.sha256)
      .map((rf) => rf.path);

    if (changedPaths.length === 0) {
      updateState({ lastSyncAt: Date.now() });
      return { folderName, writtenCount: 0, changedPaths: [] };
    }

    let writtenCount = 0;
    for (let i = 0; i < changedPaths.length; i += BATCH_MAX_FILES) {
      const slice = changedPaths.slice(i, i + BATCH_MAX_FILES);
      updateState({
        statusText: `正在写回本地 (${Math.min(i + slice.length, changedPaths.length)}/${changedPaths.length})...`,
      });
      const res = await fetch("/api/local-workspace/pull-files", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ spaceId, folderName, paths: slice }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        files?: ReadonlyArray<{ path: string; contentBase64: string }>;
        error?: string;
      };
      if (!res.ok || !data.ok || !Array.isArray(data.files)) {
        throw new Error(data.error || `拉取云端文件失败 (${res.status})`);
      }
      for (const item of data.files) {
        const bytes = base64ToUint8Array(item.contentBase64);
        await writeRelativeFile(activeHandle, item.path, bytes);
        writtenCount += 1;
      }
    }

    updateState({ lastSyncAt: Date.now() });
    return { folderName, writtenCount, changedPaths };
  } finally {
    updateState({ busy: false, statusText: null });
  }
}

export async function disconnectLocalFolder(): Promise<void> {
  activeHandle = null;
  saveMeta(null);
  await saveHandleToIdb(null);
  updateState({
    folderName: null,
    workspaceRoot: null,
    hasLiveHandle: false,
    hasSavedHandle: false,
    statusText: null,
    lastSyncAt: null,
  });
}
