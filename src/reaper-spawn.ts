import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { accountDir } from "./accounts.ts";
import { hasCode, pidAlive } from "./queue.ts";

export function marker(account: string, name: string) {
  try {
    return readFileSync(join(accountDir(account), name), "utf8").trim();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}
export function loginWindowOpen(account: string) {
  return pidAlive(Number(marker(account, "login-open")));
}
export function ensureReaper(account: string) {
  if (pidAlive(Number(marker(account, "reaper.pid")))) return;
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./reaper.ts", import.meta.url)), account],
    { detached: true, stdio: "ignore" },
  );
  if (child.pid)
    writeFileSync(join(accountDir(account), "reaper.pid"), String(child.pid), { mode: 0o600 });
  child.unref();
}
