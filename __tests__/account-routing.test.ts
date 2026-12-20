import { expect, it } from "bun:test";
import { selectMuseAccount, type SelectionConfig } from "../src/account-routing.ts";
import { MuseError } from "../src/result.ts";

const config: SelectionConfig = {
  autoSelect: true,
  thresholds: { weeklyPct: 95 },
  extraTokensPolicy: "weekly_first",
};
const main = {
  account: "main",
  loggedIn: true,
  loginWindowOpen: false,
  usage: { weeklyPct: 95, extraTokensRemaining: 500, weeklyResetsAt: "2026-12-23" },
};
const sub = {
  ...main,
  account: "sub",
  usage: { weeklyPct: 94, extraTokensRemaining: 0, weeklyResetsAt: "2026-12-24" },
};
const accounts = [main, sub];
const exhausted = [main, { ...sub, usage: { ...sub.usage, weeklyPct: 100 } }];

it("weekly_first uses sub's weekly allowance before main's extra tokens at 95%", () => {
  const result = selectMuseAccount({ config, accounts });
  expect(result).toMatchObject({ account: "sub", reason: "weekly", auto: true });
  expect(result.skipped).toMatchObject([
    { account: "main", blockedScope: "weekly", blocked: ["weekly_threshold"] },
  ]);
});

it("weekly_first falls back to extra tokens after every weekly allowance hits threshold", () => {
  const result = selectMuseAccount({ config, accounts: exhausted });
  expect(result).toMatchObject({ account: "main", reason: "extra" });
});

it("extra_allowed picks the first eligible account even with only extra tokens", () => {
  const result = selectMuseAccount({
    accounts,
    config: { ...config, extraTokensPolicy: "extra_allowed" },
  });
  expect(result).toMatchObject({ account: "main", reason: "extra" });
});

it("weekly_only reports both reset dates rather than spending extra tokens", () => {
  expect(() =>
    selectMuseAccount({
      accounts: exhausted,
      config: { ...config, extraTokensPolicy: "weekly_only" },
    }),
  ).toThrow(
    expect.objectContaining({
      code: "quota_blocked",
      details: [
        expect.objectContaining({
          account: "main",
          weeklyResetsAt: "2026-12-23",
          blocked: ["weekly_threshold", "weekly_only"],
        }),
        expect.objectContaining({
          account: "sub",
          weeklyResetsAt: "2026-12-24",
          blockedScope: "all",
        }),
      ],
    }),
  );
});

it("pins main when automatic selection is disabled", () => {
  const result = selectMuseAccount({ accounts, config: { ...config, autoSelect: false } });
  expect(result).toMatchObject({ account: "main", reason: "auto_select_disabled", auto: false });
});

it("honors explicit account over automatic weekly routing", () => {
  const result = selectMuseAccount({ accounts, config, requestedAccount: "main" });
  expect(result).toMatchObject({ account: "main", reason: "explicit", auto: false });
});

it("rejects an unknown explicit account", () => {
  expect(() => selectMuseAccount({ accounts, config, requestedAccount: "missing" })).toThrow(
    MuseError,
  );
});

it("skips logged out and interactive accounts despite available weekly quota", () => {
  const result = selectMuseAccount({
    config,
    accounts: [
      { ...sub, account: "logged-out", loggedIn: false },
      { ...sub, account: "interactive", loginWindowOpen: true },
      sub,
    ],
  });
  expect(result.account).toBe("sub");
  expect(result.skipped).toMatchObject([
    { blocked: ["logged_out"] },
    { blocked: ["login_window_open"] },
  ]);
});
