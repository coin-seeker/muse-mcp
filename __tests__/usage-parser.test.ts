import { join } from "node:path";
import { expect, it } from "bun:test";
import { atomicWrite } from "../src/accounts.ts";
import { MuseError } from "../src/result.ts";
import { parseUsageActionResponse } from "../src/usage-action.ts";
import { usageCache, usageReport } from "../src/usage.ts";
import { sandbox } from "./sandbox.ts";

// Anonymized shape of the RSC body returned by Muse's settings Server Action.
const subscription = {
  subscriptionType: "FREE",
  tier: { tierId: "hatch_free", name: "Muse Free", tierCode: "HATCH_FREE", isPaid: false },
  usage: { state: "METERED", percentUsed: 43.5, resetsAt: 1798064409, quotaStatus: "SUFFICIENT" },
  usageRowLabel: "무료 요금제",
  topupBalance: 1240000000,
  topupTotal: 1240000000,
  topupRowValueLabel: "0% 사용함(토큰 310억개 남음)",
  agreement: null,
};
function rsc(sub: unknown) {
  const line = JSON.stringify({ success: true, subscription: sub });
  return ['0:{"a":"$@1","q":"","i":false}', `1:${line}`, ""].join("\n");
}
function parseError(body: string) {
  try {
    parseUsageActionResponse(body);
  } catch (error) {
    if (error instanceof MuseError) return error.code;
    throw error;
  }
  return "parsed";
}

it("maps the subscription to exact usage values independent of UI language", () => {
  expect(parseUsageActionResponse(rsc(subscription))).toEqual({
    tierName: "Muse Free",
    weeklyPct: 43.5,
    weeklyResetsAt: "2026-12-23T22:20:09.000Z",
    quotaStatus: "SUFFICIENT",
    extraTokensPct: 0,
    extraTokensRemaining: 31000000000,
    topupTotal: 31000000000,
  });
});

it("reports partial extra token use as a percentage of the top-up total", () => {
  const usage = parseUsageActionResponse(
    rsc({ ...subscription, topupBalance: 300, topupTotal: 1000 }),
  );
  expect(usage.extraTokensPct).toBe(70);
  expect(usage.extraTokensRemaining).toBe(7500);
  expect(usage.topupTotal).toBe(25000);
});

it("returns no extra token percentage when the account has no top-up", () => {
  const usage = parseUsageActionResponse(rsc({ ...subscription, topupBalance: 0, topupTotal: 0 }));
  expect(usage.extraTokensPct).toBeNull();
  expect(usage.extraTokensRemaining).toBe(0);
  expect(usage.topupTotal).toBe(0);
});

const { resetsAt: _resetsAt, ...withoutReset } = subscription.usage;
const stringPct = { ...subscription.usage, percentUsed: "43" };
it.each([
  ["no subscription line", '0:{"a":"$@1"}\n1:{"success":false}\n'],
  ["a non-JSON body", "<html>Error</html>"],
  ["a truncated RSC line", '1:{"success":true,"subscription":{"tier"'],
  ["a string percentage", rsc({ ...subscription, usage: stringPct })],
  ["a missing reset time", rsc({ ...subscription, usage: withoutReset })],
  ["a fractional token balance", rsc({ ...subscription, topupBalance: 1.5 })],
])("throws usage_parse_failed instead of returning null for %s", (_name, body) => {
  expect(parseError(body)).toBe("usage_parse_failed");
});

it("still reads caches written by the DOM-based version", async () => {
  using env = sandbox();
  const checkedAt = new Date().toISOString();
  const legacy = {
    tierName: "무료 요금제",
    weeklyPct: 43,
    weeklyResetsAt: "2026-12-23",
    extraTokensPct: 0,
    extraTokensRemaining: 31000000000,
    checkedAt,
    rawText: ["12월 23일에 주간 한도가 재설정됩니다"],
  };
  atomicWrite(join(env.root, "state", "usage.json"), { v: 1, accounts: { main: legacy } });

  expect(usageCache.read()).toEqual({ main: legacy });
  const [main] = (await usageReport({ account: "main", refresh: false })).accounts;
  expect(main).toMatchObject({
    weeklyResetsAt: "2026-12-23",
    quotaStatus: null,
    topupTotal: null,
  });
});
