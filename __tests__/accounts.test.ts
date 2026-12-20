import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { z } from "zod";
import {
  accountCache,
  accountConfig,
  isRemovableAccount,
  listAccounts,
  readJson,
  registerAccount,
  unregisterAccount,
} from "../src/accounts.ts";
import { sandbox } from "./sandbox.ts";

it("uses independent built-in profile and port overrides", () => {
  using env = sandbox();
  expect(listAccounts()).toEqual(["main", "sub"]);
  expect(accountConfig("main")).toEqual({ profile: join(env.root, "first"), port: 9510 });
  expect(accountConfig("sub")).toEqual({ profile: join(env.root, "second"), port: 9511 });
});

it.each(["", "Main", "1bad", "../bad", "a_b", "a".repeat(33)])("rejects account %j", (name) => {
  using env = sandbox();
  expect(() => registerAccount(name)).toThrow("Invalid account name");
  expect(() => unregisterAccount(name)).toThrow("Invalid account name");
  expect(readdirSync(env.root)).toEqual([]);
});

it.each(["main", "sub"])("protects built-in account %s", (name) => {
  using env = sandbox();
  expect(isRemovableAccount(name)).toBe(false);
  expect(() => unregisterAccount(name)).toThrow("Built-in accounts cannot be removed");
  expect(readdirSync(env.root)).toEqual([]);
});

it.each(["missing", "constructor"])("rejects unknown registry key %s", (name) => {
  using env = sandbox();
  expect(() => unregisterAccount(name)).toThrow(`Unknown account: ${name}`);
  expect(readdirSync(env.root)).toEqual([]);
});

it("atomically unregisters only the selected dynamic account with private permissions", () => {
  using env = sandbox();
  writeFileSync(join(env.root, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  registerAccount("alpha");
  registerAccount("beta");
  const file = join(env.root, "state", "accounts.json");
  const before = statSync(file);
  expect(isRemovableAccount("alpha")).toBe(true);
  expect(unregisterAccount("alpha")).toEqual({
    account: "alpha",
    profile: join(env.root, "state", "chrome-profile-alpha"),
  });
  expect(listAccounts()).toEqual(["main", "sub", "beta"]);
  expect(statSync(file).ino).not.toBe(before.ino);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

it("removes one cache key and skips rewriting when it is already absent", async () => {
  using env = sandbox();
  const cache = accountCache("sample.json", z.number());
  const file = join(env.root, "state", "sample.json");
  await cache.save("alpha", 1);
  await cache.save("beta", 2);
  await cache.remove("alpha");
  expect(cache.read()).toEqual({ beta: 2 });
  const before = statSync(file);
  await cache.remove("alpha");
  expect(statSync(file).ino).toBe(before.ino);
});

it("atomically replaces the private registry and skips allocated and listening ports", () => {
  using env = sandbox();
  // Simulate a listener without opening a socket or depending on the host's port usage.
  writeFileSync(join(env.root, "lsof"), '#!/bin/sh\n[ "$2" = "-iTCP:9403" ]\n', { mode: 0o700 });
  const state = join(env.root, "state");
  const file = join(state, "accounts.json");
  expect(registerAccount("alpha")).toEqual({ account: "alpha", registered: true });
  const first = statSync(file);
  expect(first.mode & 0o777).toBe(0o600);
  expect(registerAccount("alpha")).toEqual({ account: "alpha", registered: false });
  expect(statSync(file).ino).toBe(first.ino);

  registerAccount("beta");
  expect(statSync(file).ino).not.toBe(first.ino);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(state)).toEqual(["accounts.json"]);
  expect(readJson(file)).toEqual({
    v: 1,
    accounts: {
      alpha: { profile: join(state, "chrome-profile-alpha"), port: 9402 },
      beta: { profile: join(state, "chrome-profile-beta"), port: 9404 },
    },
  });
});
