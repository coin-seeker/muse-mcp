import { setTimeout as delay } from "node:timers/promises";
import { accountDir, resolveAccount } from "./accounts.ts";
import { loadConfig } from "./config.ts";
import { acquireLock } from "./queue.ts";
import { loginWindowOpen, marker } from "./reaper-spawn.ts";
import { closeChrome } from "./browser.ts";
import { MuseError } from "./result.ts";

async function watch(account: string) {
  const { idleMs } = loadConfig();
  const owned = () => Number(marker(account, "reaper.pid")) === process.pid;
  const idle = () =>
    !loginWindowOpen(account) &&
    Date.now() - Number(marker(account, "last-activity") ?? 0) >= idleMs;
  while (owned()) {
    await delay(Math.min(idleMs, 5000));
    if (!owned() || !idle()) continue;
    try {
      const release = await acquireLock(accountDir(account), { timeoutMs: 0 });
      try {
        if (owned() && idle()) await closeChrome(account);
      } finally {
        await release();
      }
    } catch (error) {
      if (!(error instanceof MuseError && error.code === "busy")) throw error;
    }
  }
}
if (import.meta.main) await watch(resolveAccount(process.argv[2]));
