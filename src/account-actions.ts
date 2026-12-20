import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  accountConfig,
  accountDir,
  accountName,
  isRemovableAccount,
  listAccounts,
  resolveAccount,
  sharedUpdate,
  unregisterAccount,
} from "./accounts.ts";
import {
  chromeStatus,
  closeChrome,
  defaultContext,
  openChrome,
  statusCache,
  withChrome,
} from "./browser.ts";
import { loadConfig } from "./config.ts";
import { loginWindowOpen } from "./reaper-spawn.ts";
import { MuseError } from "./result.ts";
import { usageCache } from "./usage.ts";

function assertLoginClosed(name: string) {
  if (loginWindowOpen(name)) throw new MuseError("busy", "Login window is open");
}

export async function runLogout(account: string) {
  const name = resolveAccount(account);
  assertLoginClosed(name);
  await withChrome(name, async () => {
    assertLoginClosed(name);
    try {
      if (existsSync(accountConfig(name).profile) || (await chromeStatus(name)).chromeRunning) {
        const context = defaultContext(await openChrome(name, "headless"));
        await context.clearCookies({ domain: ".muse.ai" });
        await context.clearCookies({ domain: "muse.ai" });
        await context.clearCookies({ name: "hatch_sess" });
      }
    } finally {
      await closeChrome(name);
    }
  });
  const status = { loggedIn: false, expiresAt: null, checkedAt: new Date().toISOString() } as const;
  await statusCache.save(name, status);
  await usageCache.remove(name);
  return { account: name, ...status };
}

export function assertRemovableProfile(name: string) {
  const { profile } = accountConfig(name);
  const stateDir = accountDir(name);
  const root = loadConfig().stateDir;
  const expected = resolve(join(root, `chrome-profile-${name}`));
  if (
    !isRemovableAccount(name) ||
    resolve(profile) !== expected ||
    resolve(stateDir) !== resolve(root, "state", name) ||
    listAccounts().some(
      (other) => other !== name && resolve(accountConfig(other).profile) === expected,
    )
  ) {
    throw new MuseError("invalid_argument", "Refusing to delete a non-canonical profile path");
  }
  return profile;
}

export function removeStateDirIfUnregistered(name: string) {
  return sharedUpdate(() => {
    if (!listAccounts().includes(name)) rmSync(accountDir(name), { recursive: true, force: true });
  });
}

export async function runRemoveAccount(account: string) {
  if (!accountName.safeParse(account).success)
    throw new MuseError("invalid_argument", "Invalid account name");
  if (!isRemovableAccount(account))
    throw new MuseError("invalid_argument", "Built-in accounts cannot be removed");
  const name = resolveAccount(account);
  assertLoginClosed(name);
  const profile = assertRemovableProfile(name);
  const staged = await withChrome(name, async () => {
    assertLoginClosed(name);
    await closeChrome(name);
    const target = join(loadConfig().stateDir, "trash", `${name}-${randomUUID()}`);
    await sharedUpdate(() => {
      unregisterAccount(name);
      if (existsSync(profile)) {
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        renameSync(profile, target);
      }
      statusCache.drop(name);
      usageCache.drop(name);
    });
    return target;
  });
  await removeStateDirIfUnregistered(name);
  await rm(staged, { recursive: true, force: true });
  return { account: name, removed: true } as const;
}
