import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import {
  BotIcon,
  BugIcon,
  Code2Icon,
  CpuIcon,
  LayersIcon,
  TargetIcon,
  Wand2Icon,
} from "lucide-react";
import { memo, type ComponentType } from "react";

import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface CapabilityPreset {
  readonly id: string;
  readonly title: string;
  readonly badge: string;
  readonly description: string;
  readonly prompt: string;
  readonly accent: string;
  readonly icon: ComponentType<{ className?: string }>;
}

const CAPABILITY_PRESETS: ReadonlyArray<CapabilityPreset> = [
  {
    id: "dual-review",
    title: "双模型协同评审",
    badge: "Multi-Agent",
    description: "联动 封号大王 与 狗屁通 交叉审查方案与代码隐患",
    prompt:
      "请分别调用 $ask-claude 和 $ask-gpt 对当前工作区进行深度评审（架构合理性、潜在 Bug 与优化建议），最后由你汇总一份统一结论：",
    accent: "#8b5cf6",
    icon: LayersIcon,
  },
  {
    id: "deep-plan",
    title: "深度架构规划",
    badge: "Architect",
    description: "拆解模块边界、数据流与分步实施清单",
    prompt:
      "/plan 请先调研相关代码结构，再给出一份包含模块拆分、关键接口设计与验证步骤的完整实施计划：",
    accent: "#4285f4",
    icon: CpuIcon,
  },
  {
    id: "bug-hunter",
    title: "疑难 Bug 诊断",
    badge: "Debugger",
    description: "定位根因、复现路径并给出最小安全补丁",
    prompt:
      "请帮我排查并修复以下问题（先追踪调用链定位根因，再改动最小必要范围并跑测试验证）：",
    accent: "#f59e0b",
    icon: BugIcon,
  },
  {
    id: "autonomous-goal",
    title: "长程自主攻坚",
    badge: "Autonomous",
    description: "自动拆解子目标、编码、测试并闭环验收",
    prompt:
      "/goal 请持续推进以下工程目标，自动完成调研、实现、自测与修复，直到全部验证通过：",
    accent: "#10b981",
    icon: TargetIcon,
  },
  {
    id: "refactor-test",
    title: "代码重构与单测",
    badge: "Refactor",
    description: "消除重复逻辑、提升可维护性并补全测试",
    prompt:
      "请帮我重构以下模块（提炼公共逻辑、简化嵌套、保持对外行为一致），并补充或更新对应单元测试：",
    accent: "#0ea5e9",
    icon: Code2Icon,
  },
  {
    id: "interactive-ui",
    title: "交互原型生成",
    badge: "Builder",
    description: "快速构建高颜值可运行的网页或交互界面",
    prompt:
      "请帮我设计并生成一个高颜值、带流畅动效与交互体验的完整网页/组件：",
    accent: "#ec4899",
    icon: Wand2Icon,
  },
];

function engineColor(driver: ServerProvider["driver"], customAccent?: string): string {
  if (customAccent) return customAccent;
  switch (driver) {
    case "claudeAgent":
      return "#d97757";
    case "antigravity":
      return "#8c7bd1";
    case "codex":
      return "#10a37f";
    case "acpRegistry":
      return "#3b82f6";
    default:
      return "#6366f1";
  }
}

export function customEngineLabel(provider: ServerProvider): string {
  const custom = provider.displayName?.trim();
  if (provider.driver === "antigravity") {
    if (provider.instanceId === "antigravity_2") {
      return custom && !/^gemini\s*#?2$/i.test(custom) && custom.toLowerCase() !== "antigravity"
        ? custom
        : "哈基米 #2";
    }
    return "哈基米";
  }
  if (provider.driver === "claudeAgent") {
    return "封号大王";
  }
  if (provider.driver === "codex") {
    return "狗屁通";
  }
  if (provider.instanceId === "deepseekHarness") {
    return "大肥鱼";
  }
  return custom || String(provider.driver);
}

export const AgentCommandDeck = memo(function AgentCommandDeck({
  providers,
  activeInstanceId,
  onSelectEngine,
  onApplyPreset,
}: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly activeInstanceId: ProviderInstanceId | null;
  readonly onSelectEngine: (instanceId: ProviderInstanceId, modelSlug: string) => void;
  readonly onApplyPreset: (prompt: string) => void;
}) {
  const readyProviders = providers.filter(
    (provider) =>
      provider.enabled && provider.models.length > 0 && provider.instanceId !== "devReplay",
  );

  return (
    <div
      data-agent-command-deck="true"
      className="pointer-events-auto flex w-full flex-col gap-3 select-none"
    >
      {/* Centered Gemini-style multi-engine chip bar */}
      <div className="flex flex-wrap items-center justify-center gap-1.5 px-1">
        <span className="inline-flex items-center gap-1 pr-1 text-[11px] font-medium text-muted-foreground">
          <BotIcon className="size-3.5 text-[#4285f4]" aria-hidden="true" />
          <span>智能体矩阵</span>
        </span>
        {readyProviders.map((provider) => {
          const isActive = provider.instanceId === activeInstanceId;
          const color = engineColor(provider.driver, provider.accentColor);
          const label = customEngineLabel(provider);
          const defaultModel =
            provider.models.find((m) => m.isDefault)?.slug ?? provider.models[0]?.slug ?? "";
          return (
            <SharedTooltipTrigger
              key={provider.instanceId}
              render={
                <button
                  type="button"
                  onClick={() => {
                    if (defaultModel) onSelectEngine(provider.instanceId, defaultModel);
                  }}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-all duration-200",
                    isActive
                      ? "border-[#4285f4]/40 bg-background/95 text-foreground shadow-sm ring-2 ring-[#4285f4]/15 backdrop-blur-md"
                      : "border-border/55 bg-background/60 text-muted-foreground backdrop-blur-md hover:-translate-y-0.5 hover:border-border hover:bg-background/90 hover:text-foreground",
                  )}
                >
                  <span className="relative flex size-1.5 shrink-0">
                    {isActive ? (
                      <span
                        className="absolute inline-flex size-full animate-ping rounded-full opacity-75"
                        style={{ backgroundColor: color }}
                      />
                    ) : null}
                    <span
                      className="relative inline-flex size-1.5 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                  </span>
                  <span translate="no" className="notranslate">
                    {label}
                  </span>
                </button>
              }
              label={`切换到 ${label}（${provider.models.length} 个模型在线）`}
            />
          );
        })}
      </div>

      {/* 6 Gemini-style capability cards with hover shimmer */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {CAPABILITY_PRESETS.map((preset) => {
          const Icon = preset.icon;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onApplyPreset(preset.prompt)}
              className="gemini-deck-card group relative flex cursor-pointer flex-col gap-1.5 overflow-hidden rounded-2xl border border-border/55 bg-background/72 px-3.5 py-3 text-left shadow-xs backdrop-blur-md transition-all duration-200 hover:-translate-y-0.5 hover:border-[#4285f4]/35 hover:bg-background/92 hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
                  <span
                    className="flex size-6 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 group-hover:scale-110"
                    style={{
                      backgroundColor: `${preset.accent}1a`,
                      color: preset.accent,
                    }}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                  </span>
                  <span className="truncate">{preset.title}</span>
                </span>
                <span
                  translate="no"
                  className="notranslate shrink-0 rounded-full border border-border/50 bg-muted/50 px-1.5 py-px text-[10px] font-medium text-muted-foreground"
                >
                  {preset.badge}
                </span>
              </div>
              <span className="line-clamp-1 text-[11px] text-muted-foreground">
                {preset.description}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
});
