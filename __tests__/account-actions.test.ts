import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "bun:test";
import {
  removeStateDirIfUnregistered,
  runLogout,
  runRemoveAccount,
} from "../src/account-actions.ts";
import {
  accountConfig,
  accountDir,
  atomicWrite,
  listAccounts,
  readJson,
  registerAccount,
  sharedUpdate,
  unregisterAccount,
} from "../src/accounts.ts";
import { statusCache } from "../src/browser.ts";
import { MuseError } from "../src/result.ts";
import { usageCache } from "../src/usage.ts";
import { sandbox } from "./sandbox.ts";

async function seed(root: string) {
  writeFileSync(join(root, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  registerAccount("extra1");
  const checkedAt = "2025-01-01T00:00:00.000Z";
  const status = { loggedIn: true, checkedAt, expiresAt: "2099-01-01T00:00:00.000Z" };
  const usage = {
    checkedAt,
    tierName: "Plus",
    weeklyPct: 20,
    weeklyResetsAt: null,
    extraTokensPct: null,
    extraTokensRemaining: null,
    rawText: [],
  };
  await statusCache.save("extra1", status);
  await usageCache.save("extra1", usage);
  return { status, usage, profile: accountConfig("extra1").profile };
}

it("logs out and drops cached usage without launching Chrome for a missing profile", async () => {
  using env = sandbox();
  const { status, profile } = await seed(env.root);
  const result = await runLogout("extra1");
  const loggedOut = { loggedIn: false as const, expiresAt: null, checkedAt: result.checkedAt };
  expect(result).toEqual({ account: "extra1", ...loggedOut });
  expect(result.checkedAt).not.toBe(status.checkedAt);
  expect(statusCache.read().extra1).toEqual(loggedOut);
  expect(usageCache.read()).not.toHaveProperty("extra1");
  expect(existsSync(profile)).toBe(false);
  expect(listAccounts()).toContain("extra1");
});

for (const action of [runLogout, runRemoveAccount]) {
  it(`${action.name} rejects unknown accounts before acquiring a lock`, async () => {
    using env = sandbox();
    const result = action("missing");
    await expect(result).rejects.toBeInstanceOf(MuseError);
    await expect(result).rejects.toMatchObject({ code: "invalid_argument" });
    expect(readdirSync(env.root)).toEqual([]);
  });

  it(`${action.name} fails fast during an interactive login`, async () => {
    using env = sandbox();
    const { status, usage } = await seed(env.root);
    const dir = accountDir("extra1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "login-open"), String(process.pid));
    const result = action("extra1");
    await expect(result).rejects.toBeInstanceOf(MuseError);
    await expect(result).rejects.toMatchObject({ code: "busy" });
    expect(readdirSync(dir)).toEqual(["login-open"]);
    expect(statusCache.read().extra1).toEqual(status);
    expect(usageCache.read().extra1).toEqual(usage);
  });
}

it.each(["main", "sub", "../bad"])("rejects removal of %s", async (name) => {
  using env = sandbox();
  const result = runRemoveAccount(name);
  await expect(result).rejects.toBeInstanceOf(MuseError);
  await expect(result).rejects.toMatchObject({ code: "invalid_argument" });
  expect(readdirSync(env.root)).toEqual([]);
});

it("releases the account lock before cleanup and leaves the name free for reuse", async () => {
  using env = sandbox();
  const { profile } = await seed(env.root);
  mkdirSync(profile);
  writeFileSync(join(profile, "old"), "old");
  const state = join(env.root, "state");
  const dir = accountDir("extra1");
  mkdirSync(dir, { recursive: true });

  expect(await runRemoveAccount("extra1")).toEqual({ account: "extra1", removed: true });
  expect(existsSync(profile)).toBe(false);
  expect(existsSync(dir)).toBe(false);
  expect(readdirSync(join(state, "trash"))).toEqual([]);
  expect(readJson(join(state, "accounts.json"))).toEqual({ v: 1, accounts: {} });
  expect(registerAccount("extra1").registered).toBe(true);
  expect(accountConfig("extra1").profile).toBe(join(state, "chrome-profile-extra1"));
  expect(statusCache.read()).not.toHaveProperty("extra1");
  expect(usageCache.read()).not.toHaveProperty("extra1");
});

it("preserves state while registered and removes it only after unregistration", async () => {
  using env = sandbox();
  await seed(env.root);
  const dir = accountDir("extra1");
  mkdirSync(dir, { recursive: true });
  await removeStateDirIfUnregistered("extra1");
  expect(existsSync(dir)).toBe(true);
  await sharedUpdate(() => unregisterAccount("extra1"));
  await removeStateDirIfUnregistered("extra1");
  expect(existsSync(dir)).toBe(false);
});

it.each(["sibling", "main", "shared"])("preserves all data on unsafe profile: %s", async (kind) => {
  using env = sandbox();
  const { profile, status, usage } = await seed(env.root);
  const sibling = join(env.root, "sibling");
  const main = accountConfig("main").profile;
  const state = join(env.root, "state");
  const other = join(state, "chrome-profile-other");
  const file = join(state, "accounts.json");
  const registry = {
    v: 1,
    accounts: {
      extra1: {
        profile: kind === "shared" ? profile : kind === "main" ? main : sibling,
        port: 9402,
      },
      other: { profile: kind === "shared" ? profile : other, port: 9403 },
    },
  };
  atomicWrite(file, registry);
  const dirs = [sibling, main, profile, other, accountDir("extra1")];
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "chrome-mode"), "headless");
  }

  await expect(runRemoveAccount("extra1")).rejects.toMatchObject({ code: "invalid_argument" });
  for (const dir of dirs) expect(readdirSync(dir)).toEqual(["chrome-mode"]);
  expect(readJson(file)).toEqual(registry);
  expect(statusCache.read().extra1).toEqual(status);
  expect(usageCache.read().extra1).toEqual(usage);
});
