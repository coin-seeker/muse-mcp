import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { accountDir, atomicWrite } from "../src/accounts.ts";
import { statusCache } from "../src/browser.ts";
import { usageCache, usageReport } from "../src/usage.ts";
import { sandbox } from "./sandbox.ts";

it("reports cached session and quota details and recommends an available account", async () => {
  using env = sandbox();
  const state = join(env.root, "state");
  atomicWrite(join(state, "accounts.json"), {
    v: 1,
    accounts: { extra1: { profile: join(state, "chrome-profile-extra1"), port: 9402 } },
  });
  const checkedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  mkdirSync(accountDir("main"), { recursive: true });
  writeFileSync(join(accountDir("main"), "login-open"), String(process.pid));
  for (const name of ["main", "extra1"]) {
    await statusCache.save(name, { loggedIn: true, expiresAt, checkedAt });
    await usageCache.save(name, {
      checkedAt,
      tierName: "Plus",
      weeklyPct: 25,
      weeklyResetsAt: null,
      extraTokensPct: 12,
      extraTokensRemaining: 125,
      rawText: [],
    });
  }

  const report = await usageReport({ refresh: false });
  expect(report.recommended).toBe("extra1");
  expect(report.accounts).toMatchObject([
    { account: "main", loggedIn: true, expiresAt, loginWindowOpen: true, removable: false },
    { account: "sub", loggedIn: false, expiresAt: null, loginWindowOpen: false, removable: false },
    {
      account: "extra1",
      loggedIn: true,
      expiresAt,
      loginWindowOpen: false,
      removable: true,
      weeklyPct: 25,
      blockedScope: "none",
      checkedAt,
    },
  ]);
});

it("returns no recommendation when every account is logged out", async () => {
  using env = sandbox();
  expect((await usageReport({ refresh: false })).recommended).toBeNull();
  expect(readdirSync(env.root)).toEqual([]);
});
