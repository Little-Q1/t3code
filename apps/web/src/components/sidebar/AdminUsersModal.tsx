import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  Loader2Icon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserPlusIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { toastManager } from "../ui/toast";

interface RegisteredUserEntry {
  readonly username: string;
  readonly isAdmin: boolean;
  readonly note: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly threadCount: number;
}

interface AdminUsersModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function AdminUsersModal({ open, onClose }: AdminUsersModalProps) {
  const [users, setUsers] = useState<ReadonlyArray<RegisteredUserEntry>>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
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
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `加载成员列表失败 (${res.status})`);
      }
      setUsers(Array.isArray(data.users) ? data.users : []);
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "加载成员列表失败",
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
        title: data.created ? `已注册新账号「${u}」` : `已更新账号「${u}」密码`,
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
      toastManager.add({
        type: "error",
        title: "新密码至少 4 位",
      });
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

  const handleDeleteUser = async (targetUser: string) => {
    if (submitting) return;
    if (!window.confirm(`确定要删除账号「${targetUser}」吗？删除后对方将立即无法登录。`)) {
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
    const origin = typeof window !== "undefined" ? window.location.origin : "https://ai.littleq010806.online";
    const text = `LittleQ的智能体\n网址：${origin}\n账号：${lastCreatedInvite.username}\n密码：${lastCreatedInvite.password}\n（登录后即可直接使用，历史对话按您的账号独立保存在云端）`;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 1800);
      toastManager.add({ type: "success", title: "已复制登录邀请信息" });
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
              <h2 className="text-sm font-semibold text-foreground">成员与注册管理后台</h2>
              <p className="text-xs text-muted-foreground">
                仅管理员可见 · 开设账号实时生效，每人独立保存云端历史对话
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
          {/* Create / Register form */}
          <form
            onSubmit={(e) => void handleCreateUser(e)}
            className="space-y-3 rounded-xl border border-border/80 bg-card p-4"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <UserPlusIcon className="size-3.5 text-sky-500" />
              <span>注册新成员 / 新增账号</span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="用户名（如 xiaoming）"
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
                placeholder="备注（可选，如 室友）"
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-sky-500"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                用户名仅支持字母、数字、点、下划线或短横线
              </span>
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
                <span>立即注册开通</span>
              </button>
            </div>

            {lastCreatedInvite ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs">
                <div className="truncate text-emerald-700 dark:text-emerald-300">
                  已开通 <span className="font-mono font-semibold">{lastCreatedInvite.username}</span> /{" "}
                  <span className="font-mono font-semibold">{lastCreatedInvite.password}</span>
                </div>
                <button
                  type="button"
                  onClick={copyInviteText}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
                >
                  {copiedInvite ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
                  <span>{copiedInvite ? "已复制" : "复制发送给朋友"}</span>
                </button>
              </div>
            ) : null}
          </form>

          {/* Users list */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-foreground">
              <span>已注册成员 ({users.length})</span>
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
                              普通成员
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
                            ? ` · 创建于 ${new Date(user.createdAt).toLocaleString("zh-CN", {
                                month: "2-digit",
                                day: "2-digit",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}`
                            : ""}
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
                            <span>删除</span>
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
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modal, document.body) : null;
}
