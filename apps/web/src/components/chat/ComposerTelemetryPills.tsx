import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { GaugeIcon, SparklesIcon } from "lucide-react";
import { memo } from "react";

import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface ThreadTelemetryStats {
  readonly tokensPerSecond: number | null;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly turnCount: number;
}

export const ComposerTelemetryPills = memo(function ComposerTelemetryPills({
  contextWindow,
  stats,
  skillCount,
  onTriggerSkills,
}: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly stats: ThreadTelemetryStats;
  readonly skillCount: number;
  readonly onTriggerSkills?: () => void;
}) {
  const maxTokens =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? contextWindow.maxTokens
      : null;
  const usedTokens = contextWindow?.usedTokens ?? 0;
  const rawPct =
    contextWindow?.usedPercentage != null
      ? Math.max(0, Math.min(100, contextWindow.usedPercentage))
      : maxTokens !== null
        ? Math.max(0, Math.min(100, (usedTokens / maxTokens) * 100))
        : 0;
  const pctText = `${rawPct.toFixed(1)}%`;

  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (rawPct / 100) * circumference;
  const ringColor =
    rawPct >= 90 ? "#ef4444" : rawPct >= 80 ? "#f59e0b" : "currentColor";

  const contextTooltip = (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="font-medium text-foreground">
        上下文窗口：{pctText}
      </span>
      <span className="text-muted-foreground">
        {maxTokens !== null
          ? `${usedTokens.toLocaleString()} / ${maxTokens.toLocaleString()} tokens（${formatContextWindowTokens(usedTokens)} / ${formatContextWindowTokens(maxTokens)}）`
          : `${usedTokens.toLocaleString()} tokens 已使用`}
      </span>
      {contextWindow?.autoCompactThreshold ? (
        <span className="text-muted-foreground">
          自动压缩阈值：{formatContextWindowTokens(contextWindow.autoCompactThreshold)}
        </span>
      ) : null}
    </div>
  );

  const speedText =
    stats.tokensPerSecond !== null && Number.isFinite(stats.tokensPerSecond)
      ? `${stats.tokensPerSecond >= 100 ? Math.round(stats.tokensPerSecond) : stats.tokensPerSecond.toFixed(1)} tok/s`
      : "-- tok/s";

  const statsTooltip = (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="font-medium text-foreground">会话实时统计</span>
      <span className="text-muted-foreground">输出速度：{speedText}</span>
      <span className="text-muted-foreground">
        累计输出：{stats.totalOutputTokens.toLocaleString()} tokens
      </span>
      <span className="text-muted-foreground">
        累计输入：{stats.totalInputTokens.toLocaleString()} tokens
      </span>
      <span className="text-muted-foreground">对话轮次：{stats.turnCount} 轮</span>
    </div>
  );

  return (
    <div
      translate="no"
      data-composer-telemetry-pills="true"
      className="notranslate hidden min-w-0 shrink-0 items-center gap-1.5 sm:flex"
    >
      <SharedTooltipTrigger
        render={
          <span className="inline-flex h-6 cursor-default items-center gap-1.5 rounded-full bg-muted/75 px-2.5 text-[11px] font-medium tabular-nums text-foreground/85" />
        }
        label={contextTooltip}
        side="top"
      >
        <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 -rotate-90" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            className="text-foreground/15"
          />
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke={ringColor}
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <span>{pctText}</span>
      </SharedTooltipTrigger>

      <SharedTooltipTrigger
        render={
          <span
            className={cn(
              "inline-flex h-6 cursor-default items-center gap-1 rounded-full px-1.5 text-[11px] font-medium tabular-nums",
              stats.tokensPerSecond !== null
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-muted-foreground",
            )}
          />
        }
        label={statsTooltip}
        side="top"
      >
        <GaugeIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{speedText}</span>
      </SharedTooltipTrigger>

      {skillCount > 0 && onTriggerSkills ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              onClick={onTriggerSkills}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-border/55 bg-background/60 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:bg-muted/70 hover:text-foreground"
            />
          }
          label={`当前智能体自带 ${skillCount} 个技能（点击或输入 $ 选择）`}
          side="top"
        >
          <SparklesIcon className="size-3 shrink-0 text-[#3b82f6]" aria-hidden="true" />
          <span>技能 {skillCount}</span>
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
});
