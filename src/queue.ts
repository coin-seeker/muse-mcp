import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MuseError } from "./result.ts";

const queues = new Map<string, Promise<unknown>>();
export async function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const current = previous.then(task, task);
  queues.set(key, current);
  try {
    return await current;
  } finally {
    if (queues.get(key) === current) queues.delete(key);
  }
}
export function hasCode(error: unknown, code: string | number) {
  return error instanceof Error && "code" in error && error.code === code;
}
export function pidAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (hasCode(error, "ESRCH")) return false;
    if (hasCode(error, "EPERM")) return true;
    throw error;
  }
}
async function stale(path: string) {
  try {
    return !pidAlive(Number(await readFile(join(path, "owner"), "utf8")));
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    return Date.now() - (await stat(path)).mtimeMs > 60000;
  }
}
export async function acquireLock(
  stateDir: string,
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const path = join(stateDir, "chrome.lock");
  const reclaim = join(stateDir, "chrome.reclaim");
  const end = Date.now() + (options.timeoutMs ?? 60000);
  while (true) {
    options.signal?.throwIfAborted();
    try {
      await mkdir(path, { mode: 0o700 });
      await writeFile(join(path, "owner"), String(process.pid), { mode: 0o600 });
      return () => rm(path, { recursive: true, force: true });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
    try {
      if (await stale(path)) {
        await mkdir(reclaim);
        try {
          if (await stale(path)) await rm(path, { recursive: true, force: true });
        } finally {
          await rm(reclaim, { recursive: true, force: true });
        }
      }
    } catch (error) {
      if (!hasCode(error, "ENOENT") && !hasCode(error, "EEXIST")) throw error;
    }
    if (Date.now() >= end) throw new MuseError("busy", "Chrome busy");
    await delay(100, undefined, { signal: options.signal });
  }
}
export function withLock<T>(stateDir: string, task: () => Promise<T>, signal?: AbortSignal) {
  return serialized(stateDir, async () => {
    const release = await acquireLock(stateDir, { signal });
    const touch = () =>
      writeFile(join(stateDir, "last-activity"), String(Date.now()), { mode: 0o600 });
    try {
      await touch();
      return await task();
    } finally {
      try {
        await touch();
      } finally {
        await release();
      }
    }
  });
}
