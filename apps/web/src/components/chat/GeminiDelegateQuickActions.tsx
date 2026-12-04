import { selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor, ServerProvider } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, SparklesIcon, XIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "../../lib/utils";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";

const PREFIX_PATTERN =
  /^\$ask-(claude|gpt)(?:\s+\(model:\s*([^,)]+?)(?:,\s*(?:effort|reasoningEffort):\s*([^)]+))?\))?(?:\s+|$)/;
const DUAL_COOP_PATTERN =
  /^请(?:在同一轮)?并行?同时调用 \$ask-claude(?:（思考深度:\s*([^）]+)）)? 和 \$ask-gpt(?:（推理深度:\s*([^）]+)）)? 协同配合完成以下任务（[^）]*）：/;

const DUAL_COOP_LEVELS = [
  { id: "low", label: "低 (Low)", claudeEffort: "low", gptEffort: "low" },
  { id: "medium", label: "中等 (Medium)", claudeEffort: "medium", gptEffort: "medium" },
  { id: "high", label: "高 (High)", claudeEffort: "high", gptEffort: "high" },
  { id: "max", label: "最高 (Max)", claudeEffort: "max", gptEffort: "xhigh" },
] as const;

type DualCoopLevelId = (typeof DUAL_COOP_LEVELS)[number]["id"];

function formatDualCoopPrefix(levelId: DualCoopLevelId): string {
  const level = DUAL_COOP_LEVELS.find((item) => item.id === levelId) ?? DUAL_COOP_LEVELS[1];
  return `请在同一轮并行同时调用 $ask-claude（思考深度: ${level.claudeEffort}） 和 $ask-gpt（推理深度: ${level.gptEffort}） 协同配合完成以下任务（勿串行等待，直接各自输出精炼核心结论，最后由你整合给出最优结果）：`;
}

interface EffortChoice {
  readonly id: string;
  readonly label: string;
  readonly isDefault?: boolean;
}

interface ModelOption {
  readonly slug: string;
  readonly name: string;
  readonly effortOptionId: string | null;
  readonly efforts: ReadonlyArray<EffortChoice>;
  readonly defaultEffort: string | null;
}

function shortModelLabel(name: string, kind: "claude" | "gpt"): string {
  if (kind === "claude") {
    return name.replace(/^Claude\s+/i, "");
  }
  return name.replace(/^GPT[-\s]+/i, "");
}

function extractReasoningDescriptor(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ProviderOptionDescriptor | undefined {
  if (!descriptors) return undefined;
  return descriptors.find(
    (d) =>
      d.type === "select" &&
      (d.role === "reasoning" ||
        d.id === "effort" ||
        d.id === "reasoningEffort" ||
        d.id === "reasoning_effort"),
  );
}

/** Models the account cannot actually use; hidden from the delegate menus. */
const HIDDEN_DELEGATE_MODELS = new Set<string>(["claude-fable-5-2"]);

function modelsForDriver(
  providers: ReadonlyArray<ServerProvider>,
  driver: "claudeAgent" | "codex",
): ReadonlyArray<ModelOption> {
  const provider = providers.find((entry) => entry.enabled && entry.driver === driver);
  if (!provider) return [];
  const isRelayCodex =
    driver === "codex" && (Boolean(provider.auth.endpoint) || provider.auth.type === "apiKey");
  const seen = new Set<string>();
  const out: ModelOption[] = [];
  for (const model of provider.models) {
    if (seen.has(model.slug)) continue;
    seen.add(model.slug);
    if (HIDDEN_DELEGATE_MODELS.has(model.slug)) continue;
    if ((model as { isUnavailable?: boolean }).isUnavailable) continue;
    const descriptor = extractReasoningDescriptor(model.capabilities?.optionDescriptors);
    const rawChoices =
      descriptor && descriptor.type === "select" ? selectableProviderOptionChoices(descriptor) : [];
    const efforts: EffortChoice[] = rawChoices
      .filter((opt) => !(isRelayCodex && opt.id === "ultra"))
      .map((opt) => ({
        id: opt.id,
        label: opt.label || opt.id,
        ...(opt.isDefault ? { isDefault: true } : {}),
      }));
    const defaultEffort =
      efforts.find((opt) => opt.isDefault)?.id ??
      (efforts.some((opt) => opt.id === "high") ? "high" : (efforts[0]?.id ?? null));
    out.push({
      slug: model.slug,
      name: model.name || model.slug,
      effortOptionId: descriptor?.id ?? (driver === "claudeAgent" ? "effort" : "reasoningEffort"),
      efforts,
      defaultEffort,
    });
  }
  return out;
}

export const GeminiDelegateQuickActions = memo(function GeminiDelegateQuickActions({
  prompt,
  providers,
  disabled = false,
  onApplyPrefix,
}: {
  readonly prompt: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled?: boolean;
  readonly onApplyPrefix: (start: number, end: number, replacement: string) => void;
}) {
  const claudeModels = modelsForDriver(providers, "claudeAgent");
  const gptModels = modelsForDriver(providers, "codex");

  const match = PREFIX_PATTERN.exec(prompt);
  const activeTarget = match?.[1] === "claude" || match?.[1] === "gpt" ? match[1] : null;
  const activeModelSlug = match?.[2]?.trim() || null;
  const activeEffortId = match?.[3]?.trim() || null;

  const formatPrefix = (target: "claude" | "gpt", model: ModelOption, effortId: string | null) => {
    const key = model.effortOptionId ?? (target === "claude" ? "effort" : "reasoningEffort");
    const effectiveEffort =
      effortId && model.efforts.some((e) => e.id === effortId) ? effortId : model.defaultEffort;
    const detail = effectiveEffort
      ? `(model: ${model.slug}, ${key}: ${effectiveEffort})`
      : `(model: ${model.slug})`;
    return `$ask-${target} ${detail} `;
  };

  const applySelection = (target: "claude" | "gpt", model: ModelOption, effortId: string | null) => {
    const replacement = formatPrefix(target, model, effortId);
    const existingDual = DUAL_COOP_PATTERN.exec(prompt);
    if (existingDual) {
      onApplyPrefix(0, existingDual[0].length, replacement);
      return;
    }
    const existing = PREFIX_PATTERN.exec(prompt);
    if (existing) {
      onApplyPrefix(0, existing[0].length, replacement);
      return;
    }
    onApplyPrefix(0, 0, replacement);
  };

  const clearDelegate = () => {
    const existing = PREFIX_PATTERN.exec(prompt);
    if (existing) {
      onApplyPrefix(0, existing[0].length, "");
    }
  };

  const activeClaudeModel =
    activeTarget === "claude"
      ? (claudeModels.find((m) => m.slug === activeModelSlug) ?? claudeModels[0] ?? null)
      : null;
  const activeGptModel =
    activeTarget === "gpt"
      ? (gptModels.find((m) => m.slug === activeModelSlug) ?? gptModels[0] ?? null)
      : null;
  const activeModel = activeTarget === "claude" ? activeClaudeModel : activeGptModel;
  const activeEffort =
    activeModel && activeModel.efforts.length > 0
      ? (activeModel.efforts.find((e) => e.id === activeEffortId) ??
        activeModel.efforts.find((e) => e.id === activeModel.defaultEffort) ??
        activeModel.efforts[0] ??
        null)
      : null;

  const dualMatch = DUAL_COOP_PATTERN.exec(prompt);
  const isDualCoopActive = dualMatch !== null;
  const activeDualLevel: DualCoopLevelId = (() => {
    const cEffort = dualMatch?.[1]?.trim();
    if (!cEffort) return "medium";
    const found = DUAL_COOP_LEVELS.find((item) => item.claudeEffort === cEffort);
    return found?.id ?? "medium";
  })();
  const activeDualLevelObj =
    DUAL_COOP_LEVELS.find((item) => item.id === activeDualLevel) ?? DUAL_COOP_LEVELS[1];

  const applyDualCoopLevel = (levelId: DualCoopLevelId) => {
    const replacement = formatDualCoopPrefix(levelId);
    const existingDual = DUAL_COOP_PATTERN.exec(prompt);
    if (existingDual) {
      onApplyPrefix(0, existingDual[0].length, replacement);
      return;
    }
    const existingSingle = PREFIX_PATTERN.exec(prompt);
    if (existingSingle) {
      onApplyPrefix(0, existingSingle[0].length, replacement);
      return;
    }
    onApplyPrefix(0, 0, replacement);
  };

  const toggleDualCoop = () => {
    const existingDual = DUAL_COOP_PATTERN.exec(prompt);
    if (existingDual) {
      onApplyPrefix(0, existingDual[0].length, "");
      return;
    }
    applyDualCoopLevel("medium");
  };

  return (
    <div
      data-gemini-delegate-actions="true"
      className="me-1.5 flex shrink-0 items-center gap-1"
    >
      <button
        type="button"
        disabled={disabled || claudeModels.length === 0 || gptModels.length === 0}
        onClick={toggleDualCoop}
        title="同时召唤 封号大王 与 狗屁通 协同配合"
        className={cn(
          "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
          isDualCoopActive
            ? "border-[#4285f4]/60 bg-[#4285f4]/15 text-foreground"
            : "border-border/60 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        <span className="flex -space-x-0.5" aria-hidden="true">
          <span className="size-1.5 rounded-full bg-[#d97757]" />
          <span className="size-1.5 rounded-full bg-[#10a37f]" />
        </span>
        <span translate="no" className="notranslate">
          双核协同
        </span>
      </button>
      <Menu>
        <MenuTrigger
          disabled={disabled || claudeModels.length === 0}
          className={cn(
            "inline-flex h-6 max-w-44 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
            activeTarget === "claude"
              ? "border-[#d97757]/60 bg-[#d97757]/15 text-foreground"
              : "border-border/60 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: "#d97757" }}
          />
          <span className="truncate">
            {activeClaudeModel ? (
              <span translate="no" className="notranslate">
                封号大王 · {shortModelLabel(activeClaudeModel.name, "claude")}
              </span>
            ) : (
              <>
                调用{" "}
                <span translate="no" className="notranslate">
                  封号大王
                </span>
              </>
            )}
          </span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup side="top" align="start" className="max-h-72 min-w-48">
          {claudeModels.map((model) => {
            const isCurrent = activeTarget === "claude" && activeClaudeModel?.slug === model.slug;
            return (
              <MenuItem
                key={model.slug}
                onClick={() =>
                  applySelection(
                    "claude",
                    model,
                    activeTarget === "claude" ? activeEffortId : model.defaultEffort,
                  )
                }
                className="flex items-center justify-between gap-2 text-xs"
              >
                <span translate="no" className="notranslate truncate">
                  {model.name}
                </span>
                {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
              </MenuItem>
            );
          })}
          {activeTarget === "claude" ? (
            <>
              <MenuSeparator />
              <MenuItem
                onClick={clearDelegate}
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
              >
                <XIcon className="size-3.5 shrink-0" />
                <span>
                  取消调用{" "}
                  <span translate="no" className="notranslate">
                    封号大王
                  </span>
                </span>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>

      <Menu>
        <MenuTrigger
          disabled={disabled || gptModels.length === 0}
          className={cn(
            "inline-flex h-6 max-w-44 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
            activeTarget === "gpt"
              ? "border-[#10a37f]/60 bg-[#10a37f]/15 text-foreground"
              : "border-border/60 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: "#10a37f" }}
          />
          <span className="truncate">
            {activeGptModel ? (
              <span translate="no" className="notranslate">
                狗屁通 · {shortModelLabel(activeGptModel.name, "gpt")}
              </span>
            ) : (
              <>
                调用{" "}
                <span translate="no" className="notranslate">
                  狗屁通
                </span>
              </>
            )}
          </span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup side="top" align="start" className="max-h-72 min-w-48">
          {gptModels.map((model) => {
            const isCurrent = activeTarget === "gpt" && activeGptModel?.slug === model.slug;
            return (
              <MenuItem
                key={model.slug}
                onClick={() =>
                  applySelection(
                    "gpt",
                    model,
                    activeTarget === "gpt" ? activeEffortId : model.defaultEffort,
                  )
                }
                className="flex items-center justify-between gap-2 text-xs"
              >
                <span translate="no" className="notranslate truncate">
                  {model.name}
                </span>
                {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
              </MenuItem>
            );
          })}
          {activeTarget === "gpt" ? (
            <>
              <MenuSeparator />
              <MenuItem
                onClick={clearDelegate}
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
              >
                <XIcon className="size-3.5 shrink-0" />
                <span>
                  取消调用{" "}
                  <span translate="no" className="notranslate">
                    狗屁通
                  </span>
                </span>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>

      {isDualCoopActive ? (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            data-gemini-dual-effort="true"
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-[#4285f4]/45 bg-[#4285f4]/10 px-2 text-2xs font-medium text-foreground transition-colors hover:bg-[#4285f4]/18 disabled:pointer-events-none disabled:opacity-50"
          >
            <SparklesIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
            <span translate="no" className="notranslate">
              {activeDualLevelObj.label}
            </span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup side="top" align="start" className="min-w-40">
            {DUAL_COOP_LEVELS.map((level) => {
              const isCurrent = activeDualLevel === level.id;
              return (
                <MenuItem
                  key={level.id}
                  onClick={() => applyDualCoopLevel(level.id)}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span translate="no" className="notranslate">
                    {level.label}
                  </span>
                  {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                </MenuItem>
              );
            })}
          </MenuPopup>
        </Menu>
      ) : null}

      {activeTarget && activeModel && activeModel.efforts.length > 0 && activeEffort ? (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            data-gemini-delegate-effort="true"
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
              activeTarget === "claude"
                ? "border-[#d97757]/45 bg-[#d97757]/10 text-foreground hover:bg-[#d97757]/18"
                : "border-[#10a37f]/45 bg-[#10a37f]/10 text-foreground hover:bg-[#10a37f]/18",
            )}
          >
            <SparklesIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
            <span translate="no" className="notranslate">
              {activeEffort.label}
            </span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup side="top" align="start" className="min-w-36">
            {activeModel.efforts.map((effort) => {
              const isCurrent = activeEffort.id === effort.id;
              return (
                <MenuItem
                  key={effort.id}
                  onClick={() => applySelection(activeTarget, activeModel, effort.id)}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span translate="no" className="notranslate">
                    {effort.label}
                  </span>
                  {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                </MenuItem>
              );
            })}
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
});
