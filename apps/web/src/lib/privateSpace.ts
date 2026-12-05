import { useEffect, useSyncExternalStore } from "react";

const STORAGE_KEY = "littleq:private-space:v1";
const ADMIN_PASSCODE = "littleq";

export interface PrivateSpaceState {
  readonly spaceId: string;
  readonly accountUsername: string | null;
  readonly isServerAdmin: boolean;
  readonly pendingCount: number;
  readonly personalWorkspaceRoot: string | null;
  readonly allowedProviders: ReadonlyArray<string>;
  readonly isolateMode: boolean;
  readonly adminUnlocked: boolean;
  readonly ownedThreadIds: ReadonlyArray<string>;
}

const ALL_MANAGED_PROVIDERS: ReadonlyArray<string> = ["antigravity", "claudeAgent", "codex"];

function isLocalhostEnv(): boolean {
  if (typeof window === "undefined") return true;
  const host = window.location.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function generateSpaceId(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `sp_${hex}`;
}

function loadInitialState(): PrivateSpaceState {
  const defaultIsolate = !isLocalhostEnv();
  if (typeof window === "undefined") {
    return {
      spaceId: "sp_ssr_default",
      accountUsername: null,
      isServerAdmin: false,
      pendingCount: 0,
      personalWorkspaceRoot: null,
      allowedProviders: ALL_MANAGED_PROVIDERS,
      isolateMode: defaultIsolate,
      adminUnlocked: false,
      ownedThreadIds: [],
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PrivateSpaceState>;
      const spaceId =
        typeof parsed.spaceId === "string" && /^[a-zA-Z0-9_-]{4,48}$/.test(parsed.spaceId)
          ? parsed.spaceId
          : generateSpaceId();
      const ownedThreadIds = Array.isArray(parsed.ownedThreadIds)
        ? Array.from(new Set(parsed.ownedThreadIds.filter((v): v is string => typeof v === "string")))
        : [];
      const isolateMode =
        typeof parsed.isolateMode === "boolean" ? parsed.isolateMode : defaultIsolate;
      const adminUnlocked = parsed.adminUnlocked === true;
      return {
        spaceId,
        accountUsername: typeof parsed.accountUsername === "string" ? parsed.accountUsername : null,
        isServerAdmin: parsed.isServerAdmin === true,
        pendingCount: 0,
        personalWorkspaceRoot:
          typeof parsed.personalWorkspaceRoot === "string" ? parsed.personalWorkspaceRoot : null,
        allowedProviders:
          Array.isArray(parsed.allowedProviders) && parsed.allowedProviders.length > 0
            ? parsed.allowedProviders.filter((v): v is string => typeof v === "string")
            : ALL_MANAGED_PROVIDERS,
        isolateMode,
        adminUnlocked,
        ownedThreadIds,
      };
    }
  } catch {
    // ignore corrupted storage
  }
  const initial: PrivateSpaceState = {
    spaceId: generateSpaceId(),
    accountUsername: null,
    isServerAdmin: false,
    pendingCount: 0,
    personalWorkspaceRoot: null,
    allowedProviders: ALL_MANAGED_PROVIDERS,
    isolateMode: defaultIsolate,
    adminUnlocked: false,
    ownedThreadIds: [],
  };
  saveState(initial);
  return initial;
}

function saveState(state: PrivateSpaceState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

let currentState: PrivateSpaceState = loadInitialState();
const listeners = new Set<() => void>();
let meSyncStarted = false;

function emit(next: PrivateSpaceState): void {
  currentState = next;
  saveState(next);
  for (const listener of listeners) {
    listener();
  }
}

export function getPrivateSpaceState(): PrivateSpaceState {
  return currentState;
}

export function getPrivateSpaceId(): string {
  return currentState.spaceId;
}

export function isProviderDriverAllowed(
  driver: string | null | undefined,
  space: PrivateSpaceState = currentState,
): boolean {
  if (!driver) return true;
  if (!space.accountUsername || space.isServerAdmin) return true;
  return space.allowedProviders.includes(driver);
}

export function isWorkspaceVisibleToCurrentSpace(
  workspaceRoot: string | null | undefined,
  space: PrivateSpaceState = currentState,
): boolean {
  if (!workspaceRoot) return true;
  if (!space.accountUsername || space.isServerAdmin) return true;
  if (!space.personalWorkspaceRoot) return true;
  const normalizedTarget = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  const normalizedRoot = space.personalWorkspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  return (
    normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}/`)
  );
}

export function isThreadOwnedByCurrentSpace(
  threadId: string,
  parentThreadId?: string | null,
): boolean {
  if (!currentState.isolateMode) return true;
  if (currentState.ownedThreadIds.includes(threadId)) return true;
  if (parentThreadId && currentState.ownedThreadIds.includes(parentThreadId)) return true;
  return false;
}

export function claimPrivateThread(threadId: string | null | undefined): void {
  if (!threadId || typeof threadId !== "string") return;
  if (currentState.ownedThreadIds.includes(threadId)) return;
  const nextOwned = [...currentState.ownedThreadIds, threadId];
  emit({ ...currentState, ownedThreadIds: nextOwned });

  if (typeof fetch !== "undefined") {
    void fetch("/api/local-workspace/space-threads", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: currentState.spaceId,
        threadIds: [threadId],
      }),
    }).catch(() => {});
  }
}

export async function syncPrivateSpaceFromServer(spaceId = currentState.spaceId): Promise<void> {
  if (typeof fetch === "undefined") return;
  try {
    const res = await fetch(
      `/api/local-workspace/me?spaceId=${encodeURIComponent(spaceId)}`,
      { credentials: "include", cache: "no-store" },
    );
    if (!res.ok) return;
    const data = (await res.json()) as {
      ok?: boolean;
      username?: string | null;
      spaceId?: string;
      isAdmin?: boolean;
      pendingCount?: number;
      threadIds?: string[];
      personalWorkspaceRoot?: string | null;
      allowedProviders?: string[];
    };
    if (!data?.ok) return;

    const serverThreads = Array.isArray(data.threadIds) ? data.threadIds : [];
    const serverUsername = typeof data.username === "string" && data.username ? data.username : null;
    const serverSpaceId = typeof data.spaceId === "string" && data.spaceId ? data.spaceId : currentState.spaceId;
    const isServerAdmin = data.isAdmin === true;
    const pendingCount =
      typeof data.pendingCount === "number" && Number.isFinite(data.pendingCount)
        ? Math.max(0, data.pendingCount)
        : 0;
    const personalWorkspaceRoot =
      typeof data.personalWorkspaceRoot === "string" && data.personalWorkspaceRoot.trim()
        ? data.personalWorkspaceRoot.trim()
        : null;
    const allowedProviders =
      Array.isArray(data.allowedProviders) && data.allowedProviders.length > 0
        ? data.allowedProviders.filter((v): v is string => typeof v === "string")
        : isServerAdmin || !serverUsername
          ? ALL_MANAGED_PROVIDERS
          : ["antigravity"];

    // When authenticated via server account gate, server thread ownership is authoritative
    // so logging in on any device/browser immediately shows that user's own history only.
    const nextOwned = serverUsername
      ? Array.from(new Set(serverThreads))
      : Array.from(new Set([...currentState.ownedThreadIds, ...serverThreads]));

    // Non-admin account users are always isolated to their own server history
    const nextIsolateMode = serverUsername && !isServerAdmin ? true : currentState.isolateMode;

    emit({
      ...currentState,
      spaceId: serverSpaceId,
      accountUsername: serverUsername,
      isServerAdmin,
      pendingCount,
      personalWorkspaceRoot,
      allowedProviders,
      adminUnlocked: isServerAdmin ? true : currentState.adminUnlocked,
      isolateMode: nextIsolateMode,
      ownedThreadIds: nextOwned,
    });
  } catch {
    // ignore offline/unauthenticated
  }
}

export async function switchPrivateSpaceId(nextSpaceIdRaw: string): Promise<boolean> {
  if (currentState.accountUsername) return false;
  const cleaned = nextSpaceIdRaw.trim().replace(/[^a-zA-Z0-9_-]+/g, "");
  if (cleaned.length < 4 || cleaned.length > 48) return false;
  emit({
    ...currentState,
    spaceId: cleaned,
    ownedThreadIds: [],
  });
  await syncPrivateSpaceFromServer(cleaned);
  return true;
}

export function setIsolateMode(isolateMode: boolean): void {
  if (currentState.accountUsername && !currentState.isServerAdmin && !isolateMode) {
    return;
  }
  emit({ ...currentState, isolateMode });
}

export function verifyAndToggleGlobalView(passcode: string): boolean {
  if (currentState.accountUsername && !currentState.isServerAdmin) return false;
  if (passcode.trim() !== ADMIN_PASSCODE) return false;
  emit({
    ...currentState,
    adminUnlocked: true,
    isolateMode: false,
  });
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setPendingCount(pendingCount: number): void {
  const safe = Math.max(0, Math.floor(pendingCount));
  if (currentState.pendingCount === safe) return;
  emit({ ...currentState, pendingCount: safe });
}

export function usePrivateSpace(): PrivateSpaceState {
  const state = useSyncExternalStore(subscribe, getPrivateSpaceState, getPrivateSpaceState);
  useEffect(() => {
    if (meSyncStarted) return;
    meSyncStarted = true;
    void syncPrivateSpaceFromServer(state.spaceId);
    const timer = window.setTimeout(() => {
      void syncPrivateSpaceFromServer(getPrivateSpaceId());
    }, 1500);
    const poll = window.setInterval(() => {
      if (getPrivateSpaceState().isServerAdmin) {
        void syncPrivateSpaceFromServer(getPrivateSpaceId());
      }
    }, 60_000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
    };
  }, [state.spaceId]);
  return state;
}
