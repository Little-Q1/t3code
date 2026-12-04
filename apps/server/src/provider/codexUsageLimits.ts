/* @effect-diagnostics nodeBuiltinImport:off globalFetch:off */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type {
  ProviderUsageLimitsUpdate,
  ServerProviderResetCredits,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type * as CodexErrors from "effect-codex-app-server/errors";

import { clampPercent, makeUsageLimits } from "@t3tools/provider-core/server/usageLimits";

interface CodexRateLimitWindow {
  readonly usedPercent: number;
  readonly resetsAt?: number | null;
  readonly windowDurationMins?: number | null;
}

export interface CodexRateLimitSnapshot {
  readonly limitId?: string | null;
  readonly planType?: string | null;
  readonly rateLimitReachedType?: string | null;
  readonly primary?: CodexRateLimitWindow | null;
  readonly secondary?: CodexRateLimitWindow | null;
  readonly individualLimit?: {
    readonly remainingPercent: number;
    readonly resetsAt: number;
  } | null;
}

export interface CodexResetCreditsSummary {
  readonly availableCount: number;
  readonly credits?: ReadonlyArray<{
    readonly status: string;
    readonly expiresAt?: number | null;
  }> | null;
}

const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const MONTH_MINS = 30 * 24 * 60;

function isoFromEpochSeconds(value: number | null | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const dt = DateTime.make(value * 1000);
  return Option.isSome(dt) ? DateTime.formatIso(dt.value) : undefined;
}

function kindForDuration(mins: number): ServerProviderUsageWindow["kind"] {
  if (mins >= MONTH_MINS) return "monthly";
  if (mins >= WEEK_MINS) return "weekly";
  return "session";
}

function labelForKind(kind: ServerProviderUsageWindow["kind"]): string {
  return kind === "session" ? "Session" : kind === "weekly" ? "Weekly" : "Monthly";
}

/** primary/secondary are positions; without windowDurationMins, paid plans use 5-hour/weekly windows and Free/Go use monthly. */
function codexRateLimitsToWindows(
  snapshot: CodexRateLimitSnapshot,
): ReadonlyArray<ServerProviderUsageWindow> {
  // Keep model-specific limits out of main allowance rows; older CLIs omit limit IDs.
  if (snapshot.limitId && snapshot.limitId !== "codex") return [];
  const isMonthlyPlan = snapshot.planType === "free" || snapshot.planType === "go";
  const positions = [
    ["primary", snapshot.primary, isMonthlyPlan ? MONTH_MINS : SESSION_MINS],
    ["secondary", snapshot.secondary, WEEK_MINS],
  ] as const;
  const windows: ServerProviderUsageWindow[] = [];
  for (const [id, window, fallbackMins] of positions) {
    if (!window || !Number.isFinite(window.usedPercent)) continue;
    const windowDurationMins =
      typeof window.windowDurationMins === "number" ? window.windowDurationMins : fallbackMins;
    const kind = kindForDuration(windowDurationMins);
    const resetsAt = isoFromEpochSeconds(window.resetsAt);
    windows.push({
      id,
      kind,
      label: labelForKind(kind),
      usedPercent: clampPercent(window.usedPercent),
      windowDurationMins,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  const individualLimit = snapshot.individualLimit;
  if (individualLimit && Number.isFinite(individualLimit.remainingPercent)) {
    const resetsAt = isoFromEpochSeconds(individualLimit.resetsAt);
    windows.push({
      id: "individual",
      kind: "monthly",
      label: "Monthly credit limit",
      usedPercent: clampPercent(100 - individualLimit.remainingPercent),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return windows;
}

function codexResetCreditsToContract(
  summary: CodexResetCreditsSummary | null | undefined,
): ServerProviderResetCredits | undefined {
  if (!summary) return undefined;
  const expiries = (summary.credits ?? [])
    .filter((credit) => credit.status === "available")
    .map((credit) => credit.expiresAt)
    .filter((value): value is number => typeof value === "number");
  const nextExpiresAt =
    expiries.length > 0 ? isoFromEpochSeconds(Math.min(...expiries)) : undefined;
  return {
    availableCount: Math.max(0, summary.availableCount),
    ...(nextExpiresAt ? { nextExpiresAt } : {}),
  };
}

export function codexRateLimitsToLimits(input: {
  readonly snapshot: CodexRateLimitSnapshot;
  readonly rateLimitsByLimitId?:
    | Readonly<Record<string, CodexRateLimitSnapshot>>
    | null
    | undefined;
  readonly resetCredits?: CodexResetCreditsSummary | null | undefined;
  readonly checkedAt: string;
}): ServerProviderUsageLimits {
  const resetCredits = codexResetCreditsToContract(input.resetCredits);
  const windows = codexRateLimitsToWindows(input.rateLimitsByLimitId?.codex ?? input.snapshot);
  return {
    ...makeUsageLimits({
      checkedAt: input.checkedAt,
      windows,
    }),
    ...(resetCredits ? { resetCredits } : {}),
  };
}

export function codexRateLimitsToUpdate(
  snapshot: CodexRateLimitSnapshot,
  previous?: CodexRateLimitSnapshot,
): ProviderUsageLimitsUpdate | undefined {
  const previousWindows = previous ? codexRateLimitsToWindows(previous) : [];
  // Token ticks repeat session-cached limits that may predate an account probe or reset.
  const windows = codexRateLimitsToWindows(snapshot).filter((window) => {
    const existing = previousWindows.find((candidate) => candidate.id === window.id);
    return (
      !existing ||
      existing.kind !== window.kind ||
      existing.usedPercent !== window.usedPercent ||
      existing.resetsAt !== window.resetsAt ||
      existing.windowDurationMins !== window.windowDurationMins
    );
  });
  return windows.length > 0 ? { windows } : undefined;
}

export function codexRateLimitsFailureMessage(error: CodexErrors.CodexAppServerError): string {
  switch (error._tag) {
    case "CodexAppServerRequestError":
      return `Codex could not read usage (JSON-RPC ${error.code}).`;
    case "CodexAppServerSpawnError":
      return "Codex could not be started to read usage.";
    case "CodexAppServerProcessExitedError":
      return "Codex exited before it could report usage.";
    default:
      return "Codex did not answer the usage request.";
  }
}

/** Rate-limit notifications are partial: omitted fields preserve earlier session values. */
export function mergeCodexRateLimits(
  previous: CodexRateLimitSnapshot | undefined,
  update: CodexRateLimitSnapshot,
): CodexRateLimitSnapshot | undefined {
  // Model-specific snapshots must not overwrite the main allowance.
  if (update.limitId && update.limitId !== "codex") return previous;
  if (!previous) return update;
  return {
    ...previous,
    ...(update.limitId !== undefined ? { limitId: update.limitId } : {}),
    ...(update.planType !== undefined ? { planType: update.planType } : {}),
    ...(update.rateLimitReachedType !== undefined
      ? { rateLimitReachedType: update.rateLimitReachedType }
      : {}),
    ...(update.primary !== undefined ? { primary: update.primary } : {}),
    ...(update.secondary !== undefined ? { secondary: update.secondary } : {}),
    ...(update.individualLimit !== undefined ? { individualLimit: update.individualLimit } : {}),
  };
}

/** All exhausted windows must reset before a continuation can run. */
export function codexUsageLimitResetAt(
  snapshot: CodexRateLimitSnapshot | undefined,
): string | null {
  if (!snapshot) return null;
  const windows = codexRateLimitsToWindows(snapshot).filter((window) => window.usedPercent >= 100);
  if (windows.length === 0 || windows.some((window) => !window.resetsAt)) return null;
  return windows.reduce<string | null>(
    (latest, window) =>
      latest === null || Date.parse(window.resetsAt!) > Date.parse(latest)
        ? window.resetsAt!
        : latest,
    null,
  );
}

const CODEX_RESET_TEXT =
  /[Tt]ry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([AP]M)\./;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The zone Codex prints reset times in: its own `TZ`, else the server's. */
export function codexTimeZone(
  environment: Readonly<Record<string, string | undefined>>,
): DateTime.TimeZone {
  return Option.getOrElse(
    DateTime.zoneMakeNamed(environment.TZ?.replace(/^:/, "") ?? ""),
    DateTime.zoneMakeLocal,
  );
}

/**
 * Codex writes a usage limit's reset into its error text in its own local time:
 * "Try again at 3:37 PM." for today, else "try again at Nov 11th, 2026 3:37 PM.".
 * It is the only reset left when a proxy such as CLIProxyAPI strips the rate-limit snapshot.
 * `failedAt` is when Codex reported the failure, which fixes the date of today's form.
 */
export function codexMessageResetAt(
  message: string,
  failedAt: DateTime.DateTime,
  zone: DateTime.TimeZone,
): string | null {
  const match = CODEX_RESET_TEXT.exec(message);
  if (!match) return null;
  const [, month, day, year, hour, minute, meridiem] = match;
  const monthIndex = month === undefined ? undefined : MONTHS.indexOf(month);
  if (monthIndex === -1) return null;
  const today = DateTime.toParts(DateTime.setZone(failedAt, zone));
  const reset = DateTime.makeZoned(
    {
      year: monthIndex === undefined ? today.year : Number(year),
      month: monthIndex === undefined ? today.month : monthIndex + 1,
      day: monthIndex === undefined ? today.day : Number(day),
      hour: (Number(hour) % 12) + (meridiem === "PM" ? 12 : 0),
      minute: Number(minute),
    },
    // The repeated hour at a DST fall-back takes its later instant so a resume never fires early.
    { timeZone: zone, adjustForTimeZone: true, disambiguation: "later" },
  );
  if (Option.isNone(reset)) return null;
  // Codex drops the seconds, so the next minute is the first one past the reset.
  const resetAt = DateTime.add(reset.value, { minutes: 1 });
  return DateTime.isGreaterThan(resetAt, failedAt) ? DateTime.formatIso(resetAt) : null;
}

function expandTildePath(rawPath: string): string {
  if (rawPath === "~") return homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return join(homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function resolveCodexHomeDir(
  homePath: string | undefined,
  environment: NodeJS.ProcessEnv | undefined,
): string {
  return homePath?.trim()
    ? expandTildePath(homePath.trim())
    : environment?.CODEX_HOME?.trim()
      ? expandTildePath(environment.CODEX_HOME.trim())
      : join(homedir(), ".codex");
}

async function readCodexRelayApiKey(
  homePath: string | undefined,
  environment: NodeJS.ProcessEnv | undefined,
): Promise<string | undefined> {
  const resolvedHome = resolveCodexHomeDir(homePath, environment);
  try {
    const raw = await readFile(join(resolvedHome, "auth.json"), "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const key = typeof parsed.OPENAI_API_KEY === "string" ? parsed.OPENAI_API_KEY.trim() : "";
    if (key.length > 0) return key;
  } catch {
    // Fall through to environment variable lookup.
  }
  const envKey = environment?.OPENAI_API_KEY?.trim();
  return envKey && envKey.length > 0 ? envKey : undefined;
}

/** Reads a custom non-OpenAI `base_url` origin from `<codexHome>/config.toml` if configured. */
export async function readCodexRelayEndpointFromConfig(
  homePath: string | undefined,
  environment: NodeJS.ProcessEnv | undefined,
): Promise<string | undefined> {
  const resolvedHome = resolveCodexHomeDir(homePath, environment);
  try {
    const raw = await readFile(join(resolvedHome, "config.toml"), "utf8");
    const match = /^\s*base_url\s*=\s*"([^"]+)"/m.exec(raw);
    if (!match?.[1]) return undefined;
    const url = URL.parse(match[1].trim());
    if (!url || !/^https?:$/.test(url.protocol)) return undefined;
    if (url.hostname === "api.openai.com" || url.hostname === "chatgpt.com") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function formatUsdAmount(value: number): string {
  return value.toFixed(2);
}

/**
 * Queries OpenAI-compatible relay balance endpoints (`GET <origin>/v1/usage`) for custom Codex relays
 * such as `aihub.top` when Codex is configured with an API key and custom base URL.
 */
export async function probeCodexRelayUsageLimits(input: {
  readonly endpoint: string | undefined;
  readonly homePath: string | undefined;
  readonly environment: NodeJS.ProcessEnv | undefined;
  readonly checkedAt: string;
}): Promise<ServerProviderUsageLimits | undefined> {
  const endpoint =
    input.endpoint?.trim() || (await readCodexRelayEndpointFromConfig(input.homePath, input.environment));
  if (!endpoint) return undefined;
  const apiKey = await readCodexRelayApiKey(input.homePath, input.environment);
  if (!apiKey) return undefined;

  try {
    const url = new URL("/v1/usage", endpoint).toString();
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return undefined;
    const payload = (await response.json()) as Record<string, unknown>;
    const rawBalance =
      typeof payload.balance === "number"
        ? payload.balance
        : typeof payload.remaining === "number"
          ? payload.remaining
          : undefined;
    if (rawBalance === undefined || !Number.isFinite(rawBalance)) return undefined;

    const usageObj =
      payload.usage && typeof payload.usage === "object"
        ? (payload.usage as Record<string, unknown>)
        : undefined;
    const todayObj =
      usageObj?.today && typeof usageObj.today === "object"
        ? (usageObj.today as Record<string, unknown>)
        : undefined;
    const totalObj =
      usageObj?.total && typeof usageObj.total === "object"
        ? (usageObj.total as Record<string, unknown>)
        : undefined;

    const todayCost =
      typeof todayObj?.actual_cost === "number" && Number.isFinite(todayObj.actual_cost)
        ? todayObj.actual_cost
        : typeof todayObj?.cost === "number" && Number.isFinite(todayObj.cost)
          ? todayObj.cost
          : undefined;
    const totalCost =
      typeof totalObj?.actual_cost === "number" && Number.isFinite(totalObj.actual_cost)
        ? totalObj.actual_cost
        : undefined;

    const parts = [`Balance $${formatUsdAmount(rawBalance)}`];
    if (todayCost !== undefined) {
      parts.push(`Today $${formatUsdAmount(todayCost)}`);
    }
    if (totalCost !== undefined) {
      parts.push(`Total $${formatUsdAmount(totalCost)}`);
    }

    return makeUsageLimits({
      checkedAt: input.checkedAt,
      windows: [
        {
          id: "relay-balance",
          kind: "other",
          label: parts.join(" · "),
          usedPercent: rawBalance <= 0 ? 100 : 0,
        },
      ],
    });
  } catch {
    return undefined;
  }
}
