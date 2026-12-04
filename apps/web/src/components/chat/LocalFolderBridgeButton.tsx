import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  ArrowDownToLineIcon,
  ArrowUpFromLineIcon,
  FolderSyncIcon,
  Loader2Icon,
  UnlinkIcon,
} from "lucide-react";
import { useRef } from "react";

import type { DraftId } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import {
  disconnectLocalFolder,
  pickAndBindLocalFolder,
  pullCloudChangesToLocal,
  restoreAndPushLocalFolder,
  uploadFallbackFileList,
  useLocalFolderState,
  type SyncUpResult,
} from "~/lib/localFolderSync";
import { newProjectId } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

interface LocalFolderBridgeButtonProps {
  readonly draftId?: DraftId | null;
  readonly environmentId?: EnvironmentId | null;
  readonly compact?: boolean;
}

export function LocalFolderBridgeButton({
  draftId = null,
  environmentId = null,
  compact = false,
}: LocalFolderBridgeButtonProps) {
  const folderState = useLocalFolderState();
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId ?? primaryEnvironmentId;
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const openNewThread = useNewThreadHandler();
  const fallbackInputRef = useRef<HTMLInputElement>(null);

  const ensureProjectAndSwitch = async (syncResult: SyncUpResult) => {
    if (!targetEnvironmentId) return;
    const envProjects = projects.filter((p) => p.environmentId === targetEnvironmentId);
    const existing = envProjects.find((p) => p.workspaceRoot === syncResult.workspaceRoot);

    let projectId = existing?.id;
    if (!projectId) {
      projectId = newProjectId();
      const created = await createProject({
        environmentId: targetEnvironmentId,
        input: {
          projectId,
          title: `本地: ${syncResult.folderName}`,
          workspaceRoot: syncResult.workspaceRoot,
          createWorkspaceRootIfMissing: true,
          defaultModelSelection: null,
        },
      });
      if (created._tag === "Failure") {
        const err = squashAtomCommandFailure(created);
        throw err instanceof Error ? err : new Error("创建云端映射工作区失败");
      }
    }

    const projectRef = scopeProjectRef(targetEnvironmentId, projectId);
    if (draftId || !existing) {
      await openNewThread(projectRef);
    }
  };

  const handleConnect = async () => {
    if (folderState.busy) return;
    if (!folderState.supported) {
      fallbackInputRef.current?.click();
      return;
    }
    try {
      const result = await pickAndBindLocalFolder();
      if (!result) return;
      await ensureProjectAndSwitch(result);
      toastManager.add({
        type: "success",
        title: `已连接本地目录「${result.folderName}」`,
        description: `上传 ${result.uploadedCount} 个变更文件（跳过 ${result.unchangedCount} 个未改动文件），AI 现在可以直接操作此目录。`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "连接本地目录失败",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleFallbackFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const result = await uploadFallbackFileList(files);
      if (!result) return;
      await ensureProjectAndSwitch(result);
      toastManager.add({
        type: "success",
        title: `已导入目录「${result.folderName}」`,
        description: `已同步 ${result.uploadedCount} 个文件到云端专属工作区。`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "导入目录失败",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (fallbackInputRef.current) fallbackInputRef.current.value = "";
    }
  };

  const handlePush = async () => {
    if (folderState.busy) return;
    try {
      const result = await restoreAndPushLocalFolder();
      await ensureProjectAndSwitch(result);
      toastManager.add({
        type: "success",
        title: "本地变更已推至云端",
        description:
          result.uploadedCount > 0
            ? `已同步 ${result.uploadedCount} 个本地修改到云端工作区`
            : "本地与云端已完全一致，无需上传",
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "推送本地变更失败",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handlePull = async () => {
    if (folderState.busy) return;
    try {
      const result = await pullCloudChangesToLocal();
      toastManager.add({
        type: "success",
        title:
          result.writtenCount > 0
            ? `已将 ${result.writtenCount} 个文件写回本地`
            : "本地目录已是最新",
        description:
          result.writtenCount > 0
            ? `已同步至本机「${result.folderName}」：${result.changedPaths.slice(0, 3).join("、")}${result.changedPaths.length > 3 ? " 等" : ""}`
            : `「${result.folderName}」与云端 AI 工作区完全一致`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "写回本地失败",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDisconnect = async () => {
    await disconnectLocalFolder();
    toastManager.add({
      type: "info",
      title: "已断开本地文件夹绑定",
    });
  };

  const isBound = folderState.folderName !== null;

  return (
    <div translate="no" className="notranslate inline-flex items-center gap-1">
      <input
        ref={fallbackInputRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory is supported by modern browsers for folder upload fallback
        webkitdirectory=""
        className="hidden"
        onChange={(e) => void handleFallbackFiles(e.target.files)}
      />

      {!isBound ? (
        <button
          type="button"
          disabled={folderState.busy}
          onClick={() => void handleConnect()}
          className={
            compact
              ? "inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background/85 px-2.5 py-1 text-[11px] font-medium text-foreground/85 transition-colors hover:border-sky-400/60 hover:text-sky-600 dark:hover:text-sky-400"
              : "inline-flex items-center gap-1.5 rounded-full border border-sky-500/35 bg-sky-500/8 px-3 py-1 text-xs font-medium text-sky-700 transition-colors hover:bg-sky-500/15 dark:text-sky-300"
          }
          title="选择您电脑上的本地文件夹，同步到专属云端沙箱供 AI 读写，并随时一键写回本机硬盘"
        >
          {folderState.busy ? (
            <Loader2Icon className="size-3.5 animate-spin" />
          ) : (
            <FolderSyncIcon className="size-3.5" />
          )}
          <span>{folderState.statusText ?? "连接本地目录"}</span>
        </button>
      ) : (
        <div className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/8 px-2 py-0.5 text-[11px]">
          <button
            type="button"
            disabled={folderState.busy}
            onClick={() => void handleConnect()}
            className="inline-flex max-w-[140px] items-center gap-1.5 truncate font-medium text-emerald-700 hover:underline dark:text-emerald-300"
            title={`已绑定本地目录「${folderState.folderName}」，点击可切换其他本地文件夹`}
          >
            {folderState.busy ? (
              <Loader2Icon className="size-3 shrink-0 animate-spin" />
            ) : (
              <span
                className={
                  folderState.hasLiveHandle
                    ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
                    : "size-1.5 shrink-0 rounded-full bg-amber-500"
                }
              />
            )}
            <span className="truncate">
              {folderState.statusText ?? `本地: ${folderState.folderName}`}
            </span>
          </button>

          {folderState.supported ? (
            <>
              <button
                type="button"
                disabled={folderState.busy}
                onClick={() => void handlePush()}
                className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium text-foreground/80 transition-colors hover:bg-background/80 hover:text-foreground disabled:opacity-50"
                title="将本地文件夹的新改动增量推送到云端工作区"
              >
                <ArrowUpFromLineIcon className="size-3" />
                {!compact ? <span>推至云端</span> : null}
              </button>
              <button
                type="button"
                disabled={folderState.busy}
                onClick={() => void handlePull()}
                className="inline-flex items-center gap-0.5 rounded-full bg-emerald-600/90 px-2 py-0.5 text-[10px] font-medium text-white transition-colors hover:bg-emerald-600 disabled:opacity-50"
                title="把云端 AI 新增或修改的文件精准写回您的本地电脑文件夹"
              >
                <ArrowDownToLineIcon className="size-3" />
                <span>写回本地</span>
              </button>
            </>
          ) : null}

          <button
            type="button"
            disabled={folderState.busy}
            onClick={() => void handleDisconnect()}
            className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground"
            title="断开本地文件夹绑定"
          >
            <UnlinkIcon className="size-3" />
          </button>
        </div>
      )}
    </div>
  );
}
