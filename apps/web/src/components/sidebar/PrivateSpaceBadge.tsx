import { CheckIcon, CloudIcon, CopyIcon, GlobeIcon, KeyRoundIcon, LockIcon, LogOutIcon, ShieldCheckIcon, UserIcon, UsersIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  setIsolateMode,
  switchPrivateSpaceId,
  syncPrivateSpaceFromServer,
  usePrivateSpace,
  verifyAndToggleGlobalView,
} from "~/lib/privateSpace";
import { newProjectId } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";
import { AdminUsersModal } from "./AdminUsersModal";

export function PrivateSpaceBadge() {
  const space = usePrivateSpace();
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const ensuredWorkspaceRef = useRef<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const targetRoot = space.personalWorkspaceRoot;
    const username = space.accountUsername;
    if (!targetRoot || !username || !primaryEnvironmentId) return;
    if (ensuredWorkspaceRef.current === targetRoot) return;
    const exists = projects.some(
      (p) =>
        p.environmentId === primaryEnvironmentId &&
        p.archivedAt == null &&
        p.workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "") ===
          targetRoot.replaceAll("\\", "/").replace(/\/+$/, ""),
    );
    if (exists) {
      ensuredWorkspaceRef.current = targetRoot;
      return;
    }
    ensuredWorkspaceRef.current = targetRoot;
    void createProject({
      environmentId: primaryEnvironmentId,
      input: {
        projectId: newProjectId(),
        title: space.isServerAdmin ? "我的专属工作区" : `${username} 的工作区`,
        workspaceRoot: targetRoot,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
  }, [
    space.personalWorkspaceRoot,
    space.accountUsername,
    space.isServerAdmin,
    primaryEnvironmentId,
    projects,
    createProject,
  ]);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [spaceInput, setSpaceInput] = useState("");
  const [passcodeInput, setPasscodeInput] = useState("");

  const handleCopy = () => {
    void navigator.clipboard?.writeText(space.spaceId).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      toastManager.add({
        type: "success",
        title: "已复制专属空间码",
        description: `换设备后填入 ${space.spaceId} 即可找回您的历史对话`,
      });
    });
  };

  const handleSwitchSpace = async () => {
    const ok = await switchPrivateSpaceId(spaceInput);
    if (!ok) {
      toastManager.add({
        type: "error",
        title: "空间码格式无效",
        description: "请输入 4-48 位字母、数字、下划线或短横线",
      });
      return;
    }
    setSpaceInput("");
    setExpanded(false);
    toastManager.add({
      type: "success",
      title: "已切换专属空间",
      description: "历史对话列表已按新空间码同步",
    });
  };

  const handleToggleGlobal = () => {
    if (!space.isolateMode) {
      setIsolateMode(true);
      return;
    }
    if (space.isServerAdmin || space.adminUnlocked) {
      setIsolateMode(false);
      return;
    }
    const ok = verifyAndToggleGlobalView(passcodeInput);
    if (!ok) {
      toastManager.add({
        type: "error",
        title: "管理员口令不正确",
        description: "普通访客仅可查看自己的私人对话空间",
      });
      return;
    }
    setPasscodeInput("");
    setExpanded(false);
    toastManager.add({
      type: "success",
      title: "已切换为全局视图",
      description: "当前可查看所有历史对话，随时可切回私人空间",
    });
  };

  const isAccountBound = space.accountUsername !== null;

  return (
    <div translate="no" className="notranslate mt-1.5 px-1">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between rounded-lg border border-border/60 bg-background/70 px-2.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:border-border hover:text-foreground"
        title={
          isAccountBound
            ? `已按登录账号「${space.accountUsername}」自动云端同步历史对话`
            : "点击管理您的专属隐私对话空间"
        }
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          {space.isServerAdmin ? (
            <ShieldCheckIcon className="size-3 text-amber-500" />
          ) : space.isolateMode ? (
            <LockIcon className="size-3 text-emerald-500" />
          ) : (
            <GlobeIcon className="size-3 text-sky-500" />
          )}
          <span className="text-foreground/85">
            {space.isolateMode
              ? isAccountBound
                ? `${space.accountUsername}${space.isServerAdmin ? " · 管理员" : " · 个人对话"}`
                : "仅看我的对话"
              : "全部对话视图"}
          </span>
        </span>
        <span className="inline-flex items-center gap-1 font-mono text-[10px] opacity-85">
          {space.isServerAdmin && space.pendingCount > 0 ? (
            <span className="rounded-full bg-rose-500 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-white">
              待审 {space.pendingCount}
            </span>
          ) : isAccountBound ? (
            <>
              <CloudIcon className="size-3 text-emerald-500" />
              <span>云端同步</span>
            </>
          ) : (
            space.spaceId
          )}
        </span>
      </button>

      {expanded ? (
        <div className="mt-1.5 space-y-2 rounded-lg border border-border/70 bg-card p-2.5 text-[11px] shadow-xs">
          {isAccountBound ? (
            <>
              <div className="flex items-center justify-between gap-2 text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <UserIcon className="size-3" />
                  当前账号
                </span>
                <span className="font-mono font-medium text-foreground">{space.accountUsername}</span>
              </div>
              <div className="text-[10px] leading-relaxed text-muted-foreground">
                您的历史对话记录已实时保存在云端服务器，更换任何设备登录此账号均可直接查看，他人不可见。
              </div>
              <button
                type="button"
                onClick={() => {
                  void syncPrivateSpaceFromServer();
                  toastManager.add({ type: "success", title: "已从服务器刷新您的历史对话" });
                }}
                className="w-full rounded-md border border-border/70 px-2 py-1 text-center text-[11px] hover:bg-accent"
              >
                立即同步云端记录
              </button>
              {space.isServerAdmin ? (
                <div className="space-y-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setExpanded(false);
                      setAdminModalOpen(true);
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-md bg-sky-600 px-2 py-1.5 text-center text-[11px] font-medium text-white hover:bg-sky-700"
                  >
                    <UsersIcon className="size-3.5" />
                    <span>
                      注册审核与成员管理{space.pendingCount > 0 ? ` (${space.pendingCount})` : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleGlobal}
                    className="w-full rounded-md bg-primary/10 px-2 py-1 text-center text-[11px] font-medium text-primary hover:bg-primary/20"
                  >
                    {space.isolateMode ? "管理员：切换到全部对话视图" : "切回仅看我的对话"}
                  </button>
                </div>
              ) : null}
              <a
                href="/portal/logout"
                className="flex w-full items-center justify-center gap-1 rounded-md border border-border/70 px-2 py-1 text-center text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <LogOutIcon className="size-3" />
                <span>退出登录 / 切换账号</span>
              </a>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">专属空间码</span>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-0.5 font-mono text-[10px] text-foreground hover:bg-accent"
                >
                  {copied ? (
                    <CheckIcon className="size-3 text-emerald-500" />
                  ) : (
                    <CopyIcon className="size-3" />
                  )}
                  {space.spaceId}
                </button>
              </div>

              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={spaceInput}
                  onChange={(e) => setSpaceInput(e.target.value)}
                  placeholder="输入空间码找回对话..."
                  className="min-w-0 flex-1 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-foreground outline-none focus:border-primary"
                />
                <button
                  type="button"
                  onClick={() => void handleSwitchSpace()}
                  className="shrink-0 rounded-md bg-primary/10 px-2 py-1 font-medium text-primary hover:bg-primary/20"
                >
                  切换
                </button>
              </div>

              <div className="border-t border-border/50 pt-2">
                {space.isolateMode && !space.adminUnlocked ? (
                  <div className="flex items-center gap-1">
                    <KeyRoundIcon className="size-3 shrink-0 text-muted-foreground" />
                    <input
                      type="password"
                      value={passcodeInput}
                      onChange={(e) => setPasscodeInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleToggleGlobal();
                      }}
                      placeholder="管理口令（查看全部）"
                      className="min-w-0 flex-1 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-foreground outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      onClick={handleToggleGlobal}
                      className="shrink-0 rounded-md border border-border/70 px-2 py-1 text-[11px] hover:bg-accent"
                    >
                      解锁
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleToggleGlobal}
                    className="w-full rounded-md border border-border/70 px-2 py-1 text-center text-[11px] font-medium text-foreground/85 hover:bg-accent"
                  >
                    {space.isolateMode ? "切换到全部对话视图" : "切回仅看我的对话"}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}
      <AdminUsersModal open={adminModalOpen} onClose={() => setAdminModalOpen(false)} />
    </div>
  );
}
