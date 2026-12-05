import {
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  KeyRoundIcon,
  Loader2Icon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserPlusIcon,
  UsersIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { setPendingCount } from "~/lib/privateSpace";
import { toastManager } from "../ui/toast";

interface RegisteredUserEntry {
  readonly username: string;
  readonly isAdmin: boolean;
  readonly note: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly threadCount: number;
  readonly allowedProviders?: ReadonlyArray<string>;
}

const MANAGED_ENGINES = [
  { id: "antigravity", label: "哈基米", dotClass: "bg-sky-500" },
  { id: "claudeAgent", label: "封号大王", dotClass: "bg-[#d97757]" },
  { id: "codex", label: "狗屁通", dotClass: "bg-emerald-500" },
] as const;

interface PendingRegistrationEntry {
  readonly username: string;
  readonly note: string;
  readonly ip: string;
  readonly requestedAt: string;
}

interface AdminUsersModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function AdminUsersModal({ open, onClose }: AdminUsersModalProps) {
  const [users, setUsers] = useState<ReadonlyArray<RegisteredUserEntry>>([]);
  const [pending, setPending] = useState<ReadonlyArray<PendingRegistrationEntry>>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [note, setNote] = useState("");
  const [resetTarget, setResetTarget] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [lastCreatedInvite, setLastCreatedInvite] = useState<{
    username: string;
    password: string;
  } | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/local-workspace/admin/users", {
        credentials: "include",
        cache: "no-store",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        users?: RegisteredUserEntry[];
        pending?: PendingRegistrationEntry[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `加载后台数据失败 (${res.status})`);
      }
      const nextUsers = Array.isArray(data.users) ? data.users : [];
      const nextPending = Array.isArray(data.pending) ? data.pending : [];
      setUsers(nextUsers);
      setPending(nextPending);
      setPendingCount(nextPending.length);
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "加载后台数据失败",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadUsers();
    }
  }, [open, loadUsers]);

  if (!open) return null;

  const handleReview = async (targetUser: string, action: "approve" | "reject") => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/local-workspace/admin/registrations/review", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: targetUser, action }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        users?: RegisteredUserEntry[];
        pending?: PendingRegistrationEntry[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `审核操作失败 (${res.status})`);
      }
      if (Array.isArray(data.users)) setUsers(data.users);
      if (Array.isArray(data.pending)) {
        setPending(data.pending);
        setPendingCount(data.pending.length);
      }
      toastManager.add({
        type: action === "approve" ? "success" : "info",
        title:
          action === "approve"
            ? `已同意「${targetUser}」的注册申请`
            : `已拒绝「${targetUser}」的注册申请`,
        description:
          action === "approve"
            ? "账号已秒级激活，对方现在可以用自己设置的密码直接登录"
            : "已从待审核队列中移除",
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "审核操作失败",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateUser = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const u = username.trim();
    const p = password;
    if (!u || p.length < 4) {
      toastManager.add({
        type: "error",
        title: "请填写完整账号信息",
        description: "用户名 2-32 位（字母/数字/._-），密码至少 4 位",
      });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/local-workspace/admin/users", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: u, password: p, note: note.trim() }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        created?: boolean;
        users?: RegisteredUserEntry[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `保存账号失败 (${res.status})`);
      }
      if (Array.isArray(data.users)) setUsers(data.users);
      setLastCreatedInvite({ username: u, password: p });
      setCopiedInvite(false);
      setUsername("");
      setPassword("");
      setNote("");
      toastManager.add({
        type: "success",
        title: data.created ? `已开通新账号「${u}」` : `已更新账号「${u}」密码`,
        description: "已实时生效，对方现在即可直接登录使用",
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "操作失败",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetPassword = async (targetUser: string) => {
    if (submitting || resetPassword.length < 4) {
      toastManager.add({ type: "error", title: "新密码至少 4 位" });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/local-workspace/admin/users", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: targetUser, password: resetPassword }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        users?: RegisteredUserEntry[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `重置密码失败 (${res.status})`);
      }
      if (Array.isArray(data.users)) setUsers(data.users);
      setLastCreatedInvite({ username: targetUser, password: resetPassword });
      setResetTarget(null);
      setResetPassword("");
      toastManager.add({
        type: "success",
        title: `已重置「${targetUser}」的登录密码`,
        description: "该账号旧设备的登录态已自动失效",
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "重置密码失败",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleProvider = async (
    targetUser: string,
    driverId: string,
    currentProviders: ReadonlyArray<string>,
  ) => {
    if (submitting) return;
    const exists = currentProviders.includes(driverId);
    const next = exists
      ? currentProviders.filter((id) => id !== driverId)
      : [...currentProviders, driverId];
    if (next.length === 0) {
      toastManager.add({
        type: "warning",
        title: "至少保留一个引擎",
        description: "每个成员账号至少需要保留一个可用引擎",
      });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/local-workspace/admin/users/permissions", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: targetUser, allowedProviders: next }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        users?: RegisteredUserEntry[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `更新权限失败 (${res.status})`);
      }
      if (Array.isArray(data.users)) setUsers(data.users);
      toastManager.add({
        type: "success",
        title: `已更新「${targetUser}」可用引擎权限`,
        description: "对方刷新页面后立即生效",
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "更新权限失败",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteUser = async (targetUser: string) => {
    if (submitting) return;
    if (!window.confirm(`确定要删除账号「${targetUser}」吗？删除后对方所有设备会立即被踢下线。`)) {
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/local-workspace/admin/users/delete", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: targetUser }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        users?: RegisteredUserEntry[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `删除失败 (${res.status})`);
      }
      if (Array.isArray(data.users)) setUsers(data.users);
      toastManager.add({
        type: "success",
        title: `已移除账号「${targetUser}」`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "删除失败",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const copyInviteText = () => {
    if (!lastCreatedInvite) return;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "https://ai.littleq010806.online";
    const text = `LittleQ的智能体\n网址：${origin}\n账号：${lastCreatedInvite.username}\n密码：${lastCreatedInvite.password}\n（登录后即可直接使用，历史对话按您的账号独立保存在云端）`;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 1800);
      toastManager.add({ type: "success", title: "已复制登录信息" });
    });
  };

  const modal = (
    <div
      translate="no"
      className="notranslate fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
              <UsersIcon className="size-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-foreground">注册审核与成员管理后台</h2>
              <p className="text-xs text-muted-foreground">
                朋友在登录页提交注册申请后，您在此一键审核通过或拒绝
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadUsers()}
              disabled={loading}
              className="rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              title="刷新列表"
            >
              <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              title="关闭"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* Pending Registration Requests */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <ClockIcon className="size-3.5 text-amber-500" />
                <span>待审核注册申请</span>
                {pending.length > 0 ? (
                  <span className="rounded-full bg-rose-500 px-2 py-0.5 text-[10px] font-semibold text-white">
                    {pending.length}
                  </span>
                ) : null}
              </div>
              <span className="text-[11px] text-muted-foreground">
                通过后立即生效，对方即可直接登录
              </span>
            </div>

            {pending.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border/80 bg-card/50 px-4 py-5 text-center text-xs text-muted-foreground">
                当前暂无待审核的注册申请（朋友打开登录页点「申请注册」提交后会出现在这里）
              </div>
            ) : (
              <div className="divide-y divide-border/70 rounded-xl border border-amber-500/35 bg-amber-500/5">
                {pending.map((item) => (
                  <div
                    key={item.username}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-foreground">
                          {item.username}
                        </span>
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                          待审核
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-foreground/90">
                        申请说明：{item.note || "（未填写）"}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {item.requestedAt
                          ? `提交于 ${new Date(item.requestedAt).toLocaleString("zh-CN", {
                              month: "2-digit",
                              day: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}`
                          : ""}
                        {item.ip ? ` · IP ${item.ip}` : ""}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleReview(item.username, "approve")}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <CheckCircle2Icon className="size-3.5" />
                        <span>同意通过</span>
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleReview(item.username, "reject")}
                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-muted-foreground hover:border-red-500/40 hover:text-red-600 disabled:opacity-50"
                      >
                        <XCircleIcon className="size-3.5" />
                        <span>拒绝</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Approved Users List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-foreground">
              <span>已通过成员 ({users.length})</span>
            </div>

            {loading && users.length === 0 ? (
              <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
                <Loader2Icon className="mr-2 size-4 animate-spin" />
                正在加载成员列表...
              </div>
            ) : (
              <div className="divide-y divide-border/70 rounded-xl border border-border/80 bg-card">
                {users.map((user) => (
                  <div key={user.username} className="space-y-2 px-4 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-foreground">
                            {user.username}
                          </span>
                          {user.isAdmin ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              <ShieldCheckIcon className="size-3" />
                              超级管理员
                            </span>
                          ) : (
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                              正式成员
                            </span>
                          )}
                          {user.note ? (
                            <span className="truncate text-[11px] text-muted-foreground">
                              · {user.note}
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          云端历史对话：{user.threadCount} 条
                          {user.createdAt
                            ? ` · 加入于 ${new Date(user.createdAt).toLocaleString("zh-CN", {
                                month: "2-digit",
                                day: "2-digit",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}`
                            : ""}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] text-muted-foreground">可用引擎：</span>
                          {user.isAdmin ? (
                            <span className="rounded-md bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              全部引擎（管理员不受限）
                            </span>
                          ) : (
                            MANAGED_ENGINES.map((engine) => {
                              const currentList =
                                Array.isArray(user.allowedProviders) &&
                                user.allowedProviders.length > 0
                                  ? user.allowedProviders
                                  : ["antigravity"];
                              const enabled = currentList.includes(engine.id);
                              return (
                                <button
                                  key={engine.id}
                                  type="button"
                                  disabled={submitting}
                                  onClick={() =>
                                    void handleToggleProvider(
                                      user.username,
                                      engine.id,
                                      currentList,
                                    )
                                  }
                                  className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50 ${
                                    enabled
                                      ? "border-emerald-500/45 bg-emerald-500/12 text-foreground"
                                      : "border-border/70 bg-muted/40 text-muted-foreground line-through opacity-70 hover:opacity-100"
                                  }`}
                                  title={
                                    enabled
                                      ? `点击关闭「${user.username}」的 ${engine.label} 权限`
                                      : `点击开通「${user.username}」的 ${engine.label} 权限`
                                  }
                                >
                                  <span
                                    className={`size-1.5 rounded-full ${enabled ? engine.dotClass : "bg-muted-foreground/50"}`}
                                  />
                                  <span>{engine.label}</span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(resetTarget === user.username ? null : user.username);
                            setResetPassword("");
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] text-foreground/85 hover:bg-accent"
                        >
                          <KeyRoundIcon className="size-3" />
                          <span>改密码</span>
                        </button>
                        {!user.isAdmin ? (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleDeleteUser(user.username)}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 px-2.5 py-1 text-[11px] text-red-600 hover:bg-red-500/10 dark:text-red-400"
                          >
                            <Trash2Icon className="size-3" />
                            <span>移除</span>
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {resetTarget === user.username ? (
                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={resetPassword}
                          onChange={(e) => setResetPassword(e.target.value)}
                          placeholder={`输入「${user.username}」的新密码（至少4位）`}
                          className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-sky-500"
                        />
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleResetPassword(user.username)}
                          className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
                        >
                          确认修改
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Optional collapsible manual account creation */}
          <div className="rounded-xl border border-border/70 bg-card/60">
            <button
              type="button"
              onClick={() => setManualOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span className="inline-flex items-center gap-1.5">
                <UserPlusIcon className="size-3.5" />
                <span>手动代开账号（可选）</span>
              </span>
              {manualOpen ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
            </button>

            {manualOpen ? (
              <form
                onSubmit={(e) => void handleCreateUser(e)}
                className="space-y-3 border-t border-border/60 p-4"
              >
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="用户名"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-sky-500"
                  />
                  <input
                    type="text"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="登录密码（至少4位）"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-sky-500"
                  />
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="备注（可选）"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-sky-500"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    {submitting ? (
                      <Loader2Icon className="size-3.5 animate-spin" />
                    ) : (
                      <UserPlusIcon className="size-3.5" />
                    )}
                    <span>直接开通</span>
                  </button>
                </div>

                {lastCreatedInvite ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs">
                    <div className="truncate text-emerald-700 dark:text-emerald-300">
                      已更新{" "}
                      <span className="font-mono font-semibold">{lastCreatedInvite.username}</span> /{" "}
                      <span className="font-mono font-semibold">{lastCreatedInvite.password}</span>
                    </div>
                    <button
                      type="button"
                      onClick={copyInviteText}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
                    >
                      {copiedInvite ? (
                        <CheckIcon className="size-3" />
                      ) : (
                        <CopyIcon className="size-3" />
                      )}
                      <span>{copiedInvite ? "已复制" : "复制登录信息"}</span>
                    </button>
                  </div>
                ) : null}
              </form>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modal, document.body) : null;
}
