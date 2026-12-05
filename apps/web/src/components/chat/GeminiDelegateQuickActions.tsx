import { selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor, ServerProvider } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, SparklesIcon, XIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "../../lib/utils";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";

const PREFIX_PATTERN =
  /^\$ask-(claude|gpt)(?:\s+\(model:\s*([^,)]+?)(?:,\s*(?:effort|reasoningEffort):\s*([^)]+))?\))?(?:\s+|$)/;
const DUAL_COOP_PATTERN =
  /^请(?:在同一轮)?并行?同时调用 \$ask-claude(?:\s*\(model:\s*([^,)]+?)(?:,\s*effort:\s*([^)]+))?\)|（思考深度:\s*([^）]+)）)? 和 \$ask-gpt(?:\s*\(model:\s*([^,)]+?)(?:,\s*reasoningEffort:\s*([^)]+))?\)|（推理深度:\s*([^）]+)）)? 协同配合完成以下任务（[^）]*）：/;

const DUAL_COOP_LEVELS = [
  { id: "low", label: "低 (Low)", claudeEffort: "low", gptEffort: "low" },
  { id: "medium", label: "中等 (Medium)", claudeEffort: "medium", gptEffort: "medium" },
  { id: "high", label: "高 (High)", claudeEffort: "high", gptEffort: "high" },
  { id: "max", label: "最高 (Max)", claudeEffort: "max", gptEffort: "xhigh" },
] as const;

type DualCoopLevelId = (typeof DUAL_COOP_LEVELS)[number]["id"];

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

function resolveModelEffort(model: ModelOption | null, requested: string | null): string | null {
  if (!model || model.efforts.length === 0) return requested;
  if (requested && model.efforts.some((e) => e.id === requested)) {
    return requested;
  }
  return model.defaultEffort ?? model.efforts[0]?.id ?? null;
}

function formatDualCoopPrefix(options: {
  claudeModel: ModelOption | null;
  claudeEffort: string | null;
  gptModel: ModelOption | null;
  gptEffort: string | null;
}): string {
  const cEffort = resolveModelEffort(options.claudeModel, options.claudeEffort) ?? "medium";
  const gEffort = resolveModelEffort(options.gptModel, options.gptEffort) ?? "medium";
  const claudeSpec = options.claudeModel
    ? ` (model: ${options.claudeModel.slug}, effort: ${cEffort})`
    : `（思考深度: ${cEffort}）`;
  const gptSpec = options.gptModel
    ? ` (model: ${options.gptModel.slug}, reasoningEffort: ${gEffort})`
    : `（推理深度: ${gEffort}）`;
  return `请在同一轮并行同时调用 $ask-claude${claudeSpec} 和 $ask-gpt${gptSpec} 协同配合完成以下任务（勿串行等待；要求两位子模型各自控制在 500 字以内直接给出核心要点或关键代码片段，禁止长篇铺垫与冗长表格，最后由你直接整合并快速落地）：`;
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

  const dualMatch = DUAL_COOP_PATTERN.exec(prompt);
  const isDualCoopActive = dualMatch !== null;
  const dualClaudeSlug = dualMatch?.[1]?.trim() || null;
  const dualClaudeEffortRaw = (dualMatch?.[2] ?? dualMatch?.[3])?.trim() || null;
  const dualGptSlug = dualMatch?.[4]?.trim() || null;
  const dualGptEffortRaw = (dualMatch?.[5] ?? dualMatch?.[6])?.trim() || null;

  const defaultFastClaudeModel =
    claudeModels.find((m) => /sonnet/i.test(m.slug) || /sonnet/i.test(m.name)) ??
    claudeModels[0] ??
    null;
  const dualClaudeModel =
    (dualClaudeSlug ? claudeModels.find((m) => m.slug === dualClaudeSlug) : null) ??
    defaultFastClaudeModel;
  const dualGptModel =
    (dualGptSlug ? gptModels.find((m) => m.slug === dualGptSlug) : null) ?? gptModels[0] ?? null;
  const dualClaudeEffortId = resolveModelEffort(dualClaudeModel, dualClaudeEffortRaw ?? "medium");
  const dualGptEffortId = resolveModelEffort(dualGptModel, dualGptEffortRaw ?? "medium");

  const formatPrefix = (target: "claude" | "gpt", model: ModelOption, effortId: string | null) => {
    const key = model.effortOptionId ?? (target === "claude" ? "effort" : "reasoningEffort");
    const effectiveEffort =
      effortId && model.efforts.some((e) => e.id === effortId) ? effortId : model.defaultEffort;
    const detail = effectiveEffort
      ? `(model: ${model.slug}, ${key}: ${effectiveEffort})`
      : `(model: ${model.slug})`;
    return `$ask-${target} ${detail} `;
  };

  const replaceCurrentPrefix = (replacement: string) => {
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

  const applyDualConfig = (patch: {
    claudeModel?: ModelOption | null;
    claudeEffort?: string | null;
    gptModel?: ModelOption | null;
    gptEffort?: string | null;
  }) => {
    const nextClaudeModel = patch.claudeModel !== undefined ? patch.claudeModel : dualClaudeModel;
    const nextGptModel = patch.gptModel !== undefined ? patch.gptModel : dualGptModel;
    const nextClaudeEffort =
      patch.claudeEffort !== undefined ? patch.claudeEffort : dualClaudeEffortId;
    const nextGptEffort = patch.gptEffort !== undefined ? patch.gptEffort : dualGptEffortId;
    replaceCurrentPrefix(
      formatDualCoopPrefix({
        claudeModel: nextClaudeModel,
        claudeEffort: nextClaudeEffort,
        gptModel: nextGptModel,
        gptEffort: nextGptEffort,
      }),
    );
  };

  const applySelection = (target: "claude" | "gpt", model: ModelOption, effortId: string | null) => {
    if (isDualCoopActive) {
      if (target === "claude") {
        applyDualConfig({
          claudeModel: model,
          claudeEffort: resolveModelEffort(model, effortId ?? dualClaudeEffortId),
        });
      } else {
        applyDualConfig({
          gptModel: model,
          gptEffort: resolveModelEffort(model, effortId ?? dualGptEffortId),
        });
      }
      return;
    }
    replaceCurrentPrefix(formatPrefix(target, model, effortId));
  };

  const clearDelegate = () => {
    const existingDual = DUAL_COOP_PATTERN.exec(prompt);
    if (existingDual) {
      onApplyPrefix(0, existingDual[0].length, "");
      return;
    }
    const existing = PREFIX_PATTERN.exec(prompt);
    if (existing) {
      onApplyPrefix(0, existing[0].length, "");
    }
  };

  const activeClaudeModel = isDualCoopActive
    ? dualClaudeModel
    : activeTarget === "claude"
      ? (claudeModels.find((m) => m.slug === activeModelSlug) ?? claudeModels[0] ?? null)
      : null;
  const activeGptModel = isDualCoopActive
    ? dualGptModel
    : activeTarget === "gpt"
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

  const activeClaudeEffortObj =
    activeClaudeModel && activeClaudeModel.efforts.length > 0
      ? (activeClaudeModel.efforts.find(
          (e) => e.id === (isDualCoopActive ? dualClaudeEffortId : activeEffortId),
        ) ??
        activeClaudeModel.efforts.find((e) => e.id === activeClaudeModel.defaultEffort) ??
        activeClaudeModel.efforts[0] ??
        null)
      : null;

  const activeGptEffortObj =
    activeGptModel && activeGptModel.efforts.length > 0
      ? (activeGptModel.efforts.find(
          (e) => e.id === (isDualCoopActive ? dualGptEffortId : activeEffortId),
        ) ??
        activeGptModel.efforts.find((e) => e.id === activeGptModel.defaultEffort) ??
        activeGptModel.efforts[0] ??
        null)
      : null;

  const matchedDualPreset = DUAL_COOP_LEVELS.find(
    (item) =>
      (item.claudeEffort === dualClaudeEffortId ||
        (item.id === "max" &&
          (dualClaudeEffortId === "max" || dualClaudeEffortId === "xhigh"))) &&
      (item.gptEffort === dualGptEffortId ||
        (item.id === "max" && (dualGptEffortId === "xhigh" || dualGptEffortId === "high"))),
  );

  const applyDualCoopLevel = (levelId: DualCoopLevelId) => {
    const level = DUAL_COOP_LEVELS.find((item) => item.id === levelId) ?? DUAL_COOP_LEVELS[1];
    applyDualConfig({
      claudeEffort: resolveModelEffort(dualClaudeModel, level.claudeEffort),
      gptEffort: resolveModelEffort(dualGptModel, level.gptEffort),
    });
  };

  const toggleDualCoop = () => {
    const existingDual = DUAL_COOP_PATTERN.exec(prompt);
    if (existingDual) {
      onApplyPrefix(0, existingDual[0].length, "");
      return;
    }
    const seedClaudeModel =
      activeTarget === "claude" && activeClaudeModel ? activeClaudeModel : defaultFastClaudeModel;
    const seedGptModel =
      activeTarget === "gpt" && activeGptModel ? activeGptModel : (gptModels[0] ?? null);
    const seedClaudeEffort =
      activeTarget === "claude" && activeEffortId
        ? resolveModelEffort(seedClaudeModel, activeEffortId)
        : resolveModelEffort(seedClaudeModel, "medium");
    const seedGptEffort =
      activeTarget === "gpt" && activeEffortId
        ? resolveModelEffort(seedGptModel, activeEffortId)
        : resolveModelEffort(seedGptModel, "medium");
    replaceCurrentPrefix(
      formatDualCoopPrefix({
        claudeModel: seedClaudeModel,
        claudeEffort: seedClaudeEffort,
        gptModel: seedGptModel,
        gptEffort: seedGptEffort,
      }),
    );
  };

  const claudeHighlight = isDualCoopActive || activeTarget === "claude";
  const gptHighlight = isDualCoopActive || activeTarget === "gpt";

  return (
    <div
      data-gemini-delegate-actions="true"
      className="me-1.5 flex shrink-0 items-center gap-1"
    >
      <button
        type="button"
        disabled={disabled || claudeModels.length === 0 || gptModels.length === 0}
        onClick={toggleDualCoop}
        title="同时召唤 封号大王 与 狗屁通 协同配合（可在右侧分别选择模型与思考等级）"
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
            "inline-flex h-6 max-w-52 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
            claudeHighlight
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
                {isDualCoopActive && activeClaudeEffortObj
                  ? ` · ${activeClaudeEffortObj.label}`
                  : ""}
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
        <MenuPopup side="top" align="start" className="max-h-80 min-w-52 overflow-y-auto">
          <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">
            {isDualCoopActive ? "双核协同 · 封号大王模型" : "选择 封号大王 模型"}
          </div>
          {claudeModels.map((model) => {
            const isCurrent = claudeHighlight && activeClaudeModel?.slug === model.slug;
            return (
              <MenuItem
                key={model.slug}
                onClick={() =>
                  applySelection(
                    "claude",
                    model,
                    isDualCoopActive
                      ? dualClaudeEffortId
                      : activeTarget === "claude"
                        ? activeEffortId
                        : model.defaultEffort,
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
          {isDualCoopActive && activeClaudeModel && activeClaudeModel.efforts.length > 0 ? (
            <>
              <MenuSeparator />
              <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">
                封号大王 思考等级
              </div>
              {activeClaudeModel.efforts.map((effort) => {
                const isCurrent = activeClaudeEffortObj?.id === effort.id;
                return (
                  <MenuItem
                    key={effort.id}
                    onClick={() => applySelection("claude", activeClaudeModel, effort.id)}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span translate="no" className="notranslate">
                      {effort.label}
                    </span>
                    {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                  </MenuItem>
                );
              })}
            </>
          ) : null}
          {!isDualCoopActive && activeTarget === "claude" ? (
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
            "inline-flex h-6 max-w-52 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
            gptHighlight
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
                {isDualCoopActive && activeGptEffortObj ? ` · ${activeGptEffortObj.label}` : ""}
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
        <MenuPopup side="top" align="start" className="max-h-80 min-w-52 overflow-y-auto">
          <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">
            {isDualCoopActive ? "双核协同 · 狗屁通模型" : "选择 狗屁通 模型"}
          </div>
          {gptModels.map((model) => {
            const isCurrent = gptHighlight && activeGptModel?.slug === model.slug;
            return (
              <MenuItem
                key={model.slug}
                onClick={() =>
                  applySelection(
                    "gpt",
                    model,
                    isDualCoopActive
                      ? dualGptEffortId
                      : activeTarget === "gpt"
                        ? activeEffortId
                        : model.defaultEffort,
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
          {isDualCoopActive && activeGptModel && activeGptModel.efforts.length > 0 ? (
            <>
              <MenuSeparator />
              <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">
                狗屁通 思考等级
              </div>
              {activeGptModel.efforts.map((effort) => {
                const isCurrent = activeGptEffortObj?.id === effort.id;
                return (
                  <MenuItem
                    key={effort.id}
                    onClick={() => applySelection("gpt", activeGptModel, effort.id)}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span translate="no" className="notranslate">
                      {effort.label}
                    </span>
                    {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                  </MenuItem>
                );
              })}
            </>
          ) : null}
          {!isDualCoopActive && activeTarget === "gpt" ? (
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
            title="一键统一设置双核思考等级（也可在各自模型菜单里单独微调）"
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-[#4285f4]/45 bg-[#4285f4]/10 px-2 text-2xs font-medium text-foreground transition-colors hover:bg-[#4285f4]/18 disabled:pointer-events-none disabled:opacity-50"
          >
            <SparklesIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
            <span translate="no" className="notranslate">
              {matchedDualPreset ? matchedDualPreset.label : "双核自定义"}
            </span>
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup side="top" align="start" className="min-w-44">
            <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">
              一键同步双核思考等级
            </div>
            {DUAL_COOP_LEVELS.map((level) => {
              const isCurrent = matchedDualPreset?.id === level.id;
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
            <MenuSeparator />
            <MenuItem
              onClick={clearDelegate}
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <XIcon className="size-3.5 shrink-0" />
              <span>关闭双核协同</span>
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}

      {!isDualCoopActive && activeTarget && activeModel && activeModel.efforts.length > 0 && activeEffort ? (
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
