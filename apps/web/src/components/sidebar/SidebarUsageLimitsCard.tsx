import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useMessages } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, GaugeIcon } from "lucide-react";
import { memo, useEffect, useEffectEvent, useRef, useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { barColor } from "../usage/UsageLimits";
import {
  readUsagePagePreferences,
  saveUsagePagePreferences,
} from "../usage/usagePagePreferences";

const COLLAPSE_STORAGE_KEY = "t3code:sidebar-usage-limits-collapsed:v1";
const AUTO_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

interface ParsedRelayBalance {
  readonly balanceUsd: number;
  readonly balanceText: string;
  readonly todayText: string | null;
  readonly totalText: string | null;
}

interface QuotaRow {
  readonly key: string;
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly window: ServerProviderUsageWindow;
  readonly remaining: number;
  readonly relayBalance: ParsedRelayBalance | null;
}

interface ProviderQuotaGroup {
  readonly key: string;
  readonly sortRank: number;
  readonly label: string;
  readonly badge: string | null;
  readonly color: string;
  readonly rows: ReadonlyArray<QuotaRow>;
  readonly unavailableText: string | null;
  readonly summaryText: string;
  readonly summaryDotColor: string;
}

function providerSortRank(driver: ServerProvider["driver"]): number {
  switch (driver) {
    case "claudeAgent":
      return 0;
    case "antigravity":
      return 1;
    case "codex":
      return 2;
    default:
      return 10;
  }
}

function parseRelayBalance(window: ServerProviderUsageWindow): ParsedRelayBalance | null {
  if (window.id !== "relay-balance") return null;
  const balanceMatch = /Balance\s+\$([0-9]+(?:\.[0-9]+)?)/i.exec(window.label);
  if (!balanceMatch?.[1]) return null;
  const balanceUsd = Number(balanceMatch[1]);
  if (!Number.isFinite(balanceUsd)) return null;
  const todayMatch = /Today\s+\$([0-9]+(?:\.[0-9]+)?)/i.exec(window.label);
  const totalMatch = /Total\s+\$([0-9]+(?:\.[0-9]+)?)/i.exec(window.label);
  return {
    balanceUsd,
    balanceText: `$${balanceMatch[1]}`,
    todayText: todayMatch?.[1] ? `$${todayMatch[1]}` : null,
    totalText: totalMatch?.[1] ? `$${totalMatch[1]}` : null,
  };
}

function shortWindowLabel(
  driver: ServerProvider["driver"],
  window: ServerProviderUsageWindow,
): string {
  if (window.id === "relay-balance") return "余额";
  if (driver === "antigravity") {
    switch (window.id) {
      case "gemini-5h":
        return "5h";
      case "gemini-weekly":
        return "7d";
      case "3p-5h":
        return "3P 5h";
      case "3p-weekly":
        return "3P 7d";
      default:
        return window.label;
    }
  }
  if (window.id === "five_hour" || window.kind === "session") return "5h";
  if (window.id === "seven_day" || window.kind === "weekly") return "7d";
  if (window.windowDurationMins === 300) return "5h";
  if (window.windowDurationMins === 10080) return "7d";
  return window.label;
}

function orderWindows(
  driver: ServerProvider["driver"],
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  if (driver !== "antigravity") {
    return windows;
  }
  const order = ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"];
  const sorted = [...windows].sort((left, right) => {
    const li = order.indexOf(left.id);
    const ri = order.indexOf(right.id);
    return (li === -1 ? 99 : li) - (ri === -1 ? 99 : ri);
  });
  return sorted.filter((win) => win.id !== "3p-5h" || (win.usedPercent ?? 0) > 0);
}

function providerDisplayTitle(provider: ServerProvider): string {
  const customName = provider.displayName?.trim();
  if (provider.driver === "antigravity") {
    if (provider.instanceId === "antigravity_2") {
      return customName && !/^gemini\s*#?2$/i.test(customName) && customName.toLowerCase() !== "antigravity"
        ? customName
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
  return customName || String(provider.driver);
}

function providerBadge(provider: ServerProvider): string | null {
  if (provider.driver === "codex" && provider.auth.endpoint) {
    try {
      return new URL(provider.auth.endpoint).hostname;
    } catch {
      return provider.auth.endpoint;
    }
  }
  const raw = provider.auth.type?.trim();
  if (!raw) return null;
  if (/pro/i.test(raw)) return "Pro";
  if (/max/i.test(raw)) return "Max";
  if (/plus/i.test(raw)) return "Plus";
  if (raw === "oauth-personal") return "Google";
  return raw;
}

function providerAccent(provider: ServerProvider): string {
  const custom = normalizeProviderAccentColor(provider.accentColor);
  if (custom) return custom;
  if (provider.driver === "codex") return "#10a37f";
  return barColor(provider.driver);
}

function barFillColor(remaining: number, accentColor: string): string {
  if (remaining <= 5) return "#ef4444";
  if (remaining <= 20) return "#f59e0b";
  return accentColor;
}

function balanceToneColor(balanceUsd: number, accentColor: string): string {
  if (balanceUsd <= 0) return "#ef4444";
  if (balanceUsd < 5) return "#f59e0b";
  return accentColor;
}

function readInitialCollapsed(): boolean {
  try {
    return globalThis.localStorage?.getItem(COLLAPSE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export const SidebarUsageLimitsCard = memo(function SidebarUsageLimitsCard() {
  const navigate = useNavigate();
  const messages = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const [collapsed, setCollapsed] = useState(readInitialCollapsed);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const refreshingRef = useRef(false);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        globalThis.localStorage?.setItem(COLLAPSE_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors in restricted environments.
      }
      return next;
    });
  };

  const triggerRefresh = useEffectEvent((automatic: boolean) => {
    if (refreshingRef.current) return;
    const connectedIds = [...presentations]
      .filter(
        ([, presentation]) =>
          presentation.connection.phase === "connected" && presentation.serverConfig !== null,
      )
      .map(([id]) => id);
    if (connectedIds.length === 0) return;

    refreshingRef.current = true;
    if (!automatic) setIsRefreshing(true);
    void Promise.allSettled(
      connectedIds.map((environmentId) =>
        refreshUsageLimits(
          environmentId,
          () => refreshProviders({ environmentId, input: { limitsOnly: true } }),
          automatic,
        ),
      ),
    ).finally(() => {
      refreshingRef.current = false;
      setIsRefreshing(false);
      setNow(Date.now());
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- periodic background refresh of provider usage limits while tab is visible
  useEffect(() => {
    const timer = globalThis.window.setInterval(() => {
      if (globalThis.document.visibilityState === "visible") {
        triggerRefresh(true);
      }
    }, AUTO_REFRESH_INTERVAL_MS);
    return () => globalThis.window.clearInterval(timer);
  }, []);

  const groups: ProviderQuotaGroup[] = [];
  const seenKeys = new Set<string>();

  for (const [environmentId, presentation] of presentations) {
    const providers = presentation.serverConfig?.providers ?? [];
    for (const provider of providers) {
      if (!provider.enabled) continue;
      const windows = provider.usageLimits?.windows ?? [];
      const isProbeFailed =
        windows.length === 0 && provider.usageLimits?.unavailable?.reason === "probeFailed";
      if (windows.length === 0 && !isProbeFailed) continue;
      const groupKey = `${environmentId}:${provider.instanceId}`;
      if (seenKeys.has(groupKey)) continue;
      seenKeys.add(groupKey);

      const accent = providerAccent(provider);
      const ordered = orderWindows(provider.driver, windows);
      const rows: QuotaRow[] = ordered.map((window) => ({
        key: `${groupKey}:${window.id}`,
        shortLabel: shortWindowLabel(provider.driver, window),
        fullLabel: window.label,
        window,
        remaining: remainingPercent(window),
        relayBalance: parseRelayBalance(window),
      }));

      const relayRow = rows.find((row) => row.relayBalance !== null);
      const primarySummaryRow =
        relayRow ??
        (provider.driver === "antigravity"
          ? (rows.find((row) => row.window.id === "gemini-weekly") ?? rows[0])
          : (rows.find((row) => row.window.id === "seven_day" || row.window.kind === "weekly") ??
            rows[0]));

      const summaryText = isProbeFailed
        ? "--"
        : relayRow?.relayBalance
          ? relayRow.relayBalance.balanceText
          : `${primarySummaryRow?.remaining ?? 100}%`;
      const summaryDotColor = isProbeFailed
        ? "#9ca3af"
        : relayRow?.relayBalance
          ? balanceToneColor(relayRow.relayBalance.balanceUsd, accent)
          : barFillColor(primarySummaryRow?.remaining ?? 100, accent);

      groups.push({
        key: groupKey,
        sortRank: providerSortRank(provider.driver),
        label: providerDisplayTitle(provider),
        badge: providerBadge(provider),
        color: accent,
        rows,
        unavailableText: isProbeFailed ? "刷新重试" : null,
        summaryText,
        summaryDotColor,
      });
    }
  }

  if (groups.length === 0) {
    return null;
  }

  groups.sort((left, right) => left.sortRank - right.sortRank);

  const openLimitsPage = () => {
    const prefs = readUsagePagePreferences();
    if (prefs.metric !== "limits") {
      saveUsagePagePreferences({ ...prefs, metric: "limits" });
    }
    void navigate({ to: "/usage" });
  };

  return (
    <div
      data-sidebar-usage-limits="true"
      className="mx-(--sidebar-row-content-inset) flex flex-col gap-1 rounded-xl border border-border/45 bg-background/55 px-2.5 py-1.5 text-2xs text-sidebar-foreground backdrop-blur-sm dark:bg-white/[0.03]"
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={openLimitsPage}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-medium text-sidebar-foreground/90 transition-colors hover:text-sidebar-foreground"
        >
          <GaugeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {!collapsed ? (
            <span className="truncate">
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- custom quota card label */}
              {"Usage Limits"}
            </span>
          ) : (
            <span
              translate="no"
              className="notranslate flex min-w-0 flex-1 items-center gap-2 overflow-hidden font-normal text-muted-foreground tabular-nums"
            >
              {groups.map((group) => (
                <span key={group.key} className="inline-flex shrink-0 items-center gap-1">
                  <span
                    aria-hidden
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: group.summaryDotColor }}
                  />
                  <span className="truncate">
                    {group.label} {group.summaryText}
                  </span>
                </span>
              ))}
            </span>
          )}
        </button>

        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label="Refresh usage limits"
              disabled={isRefreshing}
              onClick={() => triggerRefresh(false)}
              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground disabled:opacity-50"
            >
              <RefreshIcon size="sm" refreshing={isRefreshing} className="size-3" />
            </button>
          }
          label="Refresh limits"
        />

        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={collapsed ? "Expand usage limits" : "Collapse usage limits"}
              onClick={toggleCollapsed}
              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              {collapsed ? (
                <ChevronUpIcon className="size-3.5" aria-hidden />
              ) : (
                <ChevronDownIcon className="size-3.5" aria-hidden />
              )}
            </button>
          }
          label={collapsed ? "Expand" : "Collapse"}
        />
      </div>

      {!collapsed ? (
        <div className="flex flex-col gap-2 pt-0.5">
          {groups.map((group) => (
            <div key={group.key} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-1.5">
                <span
                  translate="no"
                  className="notranslate flex min-w-0 items-center gap-1.5 font-medium text-sidebar-foreground"
                >
                  <span
                    aria-hidden
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: group.color }}
                  />
                  <span className="truncate">{group.label}</span>
                  {group.badge ? (
                    <span className="truncate rounded bg-muted px-1 py-px text-[10px] leading-tight font-normal text-muted-foreground">
                      {group.badge}
                    </span>
                  ) : null}
                </span>
              </div>

              <div className="flex flex-col gap-1">
                {group.rows.length === 0 && group.unavailableText ? (
                  <button
                    type="button"
                    onClick={() => triggerRefresh(false)}
                    className="text-left text-[11px] text-muted-foreground hover:text-sidebar-foreground"
                  >
                    暂未拉取到额度，点击刷新重试
                  </button>
                ) : null}
                {group.rows.map((row) => {
                  if (row.relayBalance) {
                    const rb = row.relayBalance;
                    return (
                      <SharedTooltipTrigger
                        key={row.key}
                        render={
                          <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                            <span className="text-muted-foreground">
                              {rb.todayText ? (
                                <>
                                  今日{" "}
                                  <span translate="no" className="notranslate">
                                    {rb.todayText}
                                  </span>
                                </>
                              ) : (
                                "余额"
                              )}
                            </span>
                            <span
                              translate="no"
                              className={cn(
                                "notranslate font-semibold",
                                rb.balanceUsd <= 0
                                  ? "text-destructive"
                                  : rb.balanceUsd < 5
                                    ? "text-amber-500"
                                    : "text-emerald-500",
                              )}
                            >
                              {rb.balanceText}
                            </span>
                          </div>
                        }
                        label={
                          <div className="flex flex-col gap-0.5 text-xs tabular-nums">
                            <span translate="no" className="notranslate font-medium text-foreground">
                              {group.label}
                              {group.badge ? ` (${group.badge})` : ""}
                            </span>
                            <span className="text-muted-foreground">
                              剩余余额：
                              <span translate="no" className="notranslate">
                                {rb.balanceText}
                              </span>
                            </span>
                            {rb.todayText ? (
                              <span className="text-muted-foreground">
                                今日消耗：
                                <span translate="no" className="notranslate">
                                  {rb.todayText}
                                </span>
                              </span>
                            ) : null}
                            {rb.totalText ? (
                              <span className="text-muted-foreground">
                                累计消耗：
                                <span translate="no" className="notranslate">
                                  {rb.totalText}
                                </span>
                              </span>
                            ) : null}
                          </div>
                        }
                      />
                    );
                  }

                  const fillColor = barFillColor(row.remaining, group.color);
                  const resetsIn = formatResetsIn(row.window, now, messages);
                  const resetsAt = row.window.resetsAt
                    ? formatUpcomingTimestamp(
                        row.window.resetsAt,
                        timestampFormat,
                        now,
                        undefined,
                        messages,
                      )
                    : null;
                  const usedPct = Math.round(row.window.usedPercent ?? 100 - row.remaining);
                  return (
                    <SharedTooltipTrigger
                      key={row.key}
                      render={
                        <div className="grid grid-cols-[2.4rem_minmax(0,1fr)_2.4rem] items-center gap-1.5">
                          <span
                            translate="no"
                            className="notranslate truncate text-[11px] text-muted-foreground"
                          >
                            {row.shortLabel}
                          </span>
                          <div className="relative h-1.5 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full transition-[width] duration-300"
                              style={{
                                width: `${Math.max(0, Math.min(100, row.remaining))}%`,
                                backgroundColor: fillColor,
                              }}
                            />
                          </div>
                          <span
                            translate="no"
                            className={cn(
                              "notranslate text-right text-[11px] font-medium tabular-nums",
                              row.remaining <= 5
                                ? "text-destructive"
                                : row.remaining <= 20
                                  ? "text-amber-500"
                                  : "text-sidebar-foreground/90",
                            )}
                          >
                            {row.remaining}%
                          </span>
                        </div>
                      }
                      label={
                        <div className="flex flex-col gap-0.5 text-xs">
                          <span translate="no" className="notranslate font-medium text-foreground">
                            {group.label} · {row.fullLabel}
                          </span>
                          <span className="text-muted-foreground tabular-nums">
                            {row.remaining}% left ({usedPct}% used)
                          </span>
                          {resetsAt ? (
                            <span className="text-muted-foreground">
                              Resets {resetsAt}
                              {resetsIn ? ` · ${resetsIn}` : ""}
                            </span>
                          ) : null}
                        </div>
                      }
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
});
