import { z } from "zod";
import { readJson } from "./accounts.ts";
import { loadConfig } from "./config.ts";
import { MuseError } from "./result.ts";

const settings = z.strictObject({
  autoSelect: z.boolean().default(true),
  thresholds: z
    .strictObject({ weeklyPct: z.number().int().min(1).max(100).default(95) })
    .prefault({}),
  extraTokensPolicy: z
    .enum(["weekly_first", "weekly_only", "extra_allowed"])
    .default("weekly_first"),
});
export type SelectionConfig = z.output<typeof settings>;
export function routingConfig() {
  return z
    .object({ muse: settings.prefault({}) })
    .parse(readJson(loadConfig().autoSwitchPath) ?? {}).muse;
}
type Usage = {
  readonly weeklyPct: number | null;
  readonly extraTokensRemaining: number | null;
  readonly weeklyResetsAt?: string | null;
};
type Candidate = {
  readonly account: string;
  readonly loggedIn: boolean;
  readonly loginWindowOpen: boolean;
  readonly usage?: Usage | null;
};
export function evaluateAccountQuota(
  usage: Usage | null | undefined,
  loggedIn: boolean,
  loginWindowOpen: boolean,
  policy: SelectionConfig["extraTokensPolicy"],
  threshold: number,
) {
  const blocked: string[] = [];
  if (!loggedIn) blocked.push("logged_out");
  if (loginWindowOpen) blocked.push("login_window_open");
  const available = !blocked.length;
  const weeklyOk = available && usage?.weeklyPct != null && usage.weeklyPct < threshold;
  const extraOk = available && policy !== "weekly_only" && (usage?.extraTokensRemaining ?? 0) > 0;
  if (available && !weeklyOk) {
    blocked.push(usage?.weeklyPct == null ? "usage_unknown" : "weekly_threshold");
    if (!extraOk)
      blocked.push(policy === "weekly_only" ? "weekly_only" : "extra_tokens_unavailable");
  }
  const blockedScope = weeklyOk ? "none" : extraOk ? "weekly" : "all";
  return { blocked, blockedScope, weeklyOk, extraOk };
}
export function selectMuseAccount({
  accounts,
  requestedAccount,
  config,
}: {
  readonly accounts: readonly Candidate[];
  readonly requestedAccount?: string;
  readonly config: SelectionConfig;
}) {
  const policy = config.extraTokensPolicy;
  if (requestedAccount !== undefined || !config.autoSelect) {
    const account = requestedAccount ?? "main";
    if (!accounts.some((a) => a.account === account))
      throw new MuseError("invalid_argument", `Unknown account: ${account}`);
    return {
      auto: false,
      account,
      policy,
      reason: requestedAccount ? "explicit" : "auto_select_disabled",
      skipped: [],
    };
  }
  const rows = accounts.map((a) => ({
    account: a.account,
    ...evaluateAccountQuota(
      a.usage,
      a.loggedIn,
      a.loginWindowOpen,
      policy,
      config.thresholds.weeklyPct,
    ),
    weeklyResetsAt: a.usage?.weeklyResetsAt ?? null,
    extraTokensRemaining: a.usage?.extraTokensRemaining ?? null,
  }));
  const selected =
    rows.find((r) => r.weeklyOk || (policy === "extra_allowed" && r.extraOk)) ??
    rows.find((r) => r.extraOk);
  if (!selected) throw new MuseError("quota_blocked", "No Muse account available", rows);
  return {
    auto: true,
    account: selected.account,
    policy,
    reason: selected.weeklyOk ? "weekly" : "extra",
    skipped: rows.filter((r) => r !== selected && !r.weeklyOk),
  };
}
