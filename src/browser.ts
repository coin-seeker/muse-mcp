import { spawn, execFile } from "node:child_process";
import { mkdir, readlink, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { z } from "zod";
import { accountConfig, accountDir, accountCache } from "./accounts.ts";
import { loadConfig } from "./config.ts";
import { hasCode, pidAlive, withLock } from "./queue.ts";
import { ensureReaper, marker, loginWindowOpen } from "./reaper-spawn.ts";
import { MuseError } from "./result.ts";

type Mode = "headed" | "headless";
const clients = new Map<string, Browser>();
export const origin = "https://muse.ai";
export const statusCache = accountCache(
  "status.json",
  z.object({ loggedIn: z.boolean(), expiresAt: z.string().nullable(), checkedAt: z.string() }),
);
export async function readAuthCookies(context: BrowserContext) {
  const session = (await context.cookies(origin)).find(
    (c) => c.name === "hatch_sess" && c.domain === ".muse.ai",
  );
  const expires = session?.expires ?? 0;
  return {
    loggedIn: Boolean(session) && (expires <= 0 || expires * 1000 > Date.now()),
    expiresAt: expires > 0 ? new Date(expires * 1000).toISOString() : null,
  };
}
export function shouldAttach(cdpUp: boolean, profileLocked: boolean) {
  return cdpUp && profileLocked;
}
async function lockPid(account: string) {
  try {
    const pid = Number(
      (await readlink(join(accountConfig(account).profile, "SingletonLock"))).split("-").at(-1),
    );
    return pidAlive(pid) ? pid : undefined;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}
function endpoint(account: string) {
  return `http://127.0.0.1:${accountConfig(account).port}`;
}
async function cdpUp(account: string) {
  try {
    const response = await fetch(`${endpoint(account)}/json/version`, {
      signal: AbortSignal.timeout(700),
      redirect: "error",
    });
    await response.body?.cancel();
    return response.ok;
  } catch (error) {
    if (error instanceof TypeError || error instanceof DOMException) return false;
    throw error;
  }
}
export async function chromeStatus(account: string) {
  return {
    chromeRunning: !!(await lockPid(account)) && (await cdpUp(account)),
    loginWindowOpen: loginWindowOpen(account),
  };
}
async function owned(account: string) {
  const pid = await lockPid(account);
  const up = await cdpUp(account);
  if (!up && !pid) return false;
  if (shouldAttach(up, !!pid)) {
    const { stdout } = await promisify(execFile)("lsof", [
      "-nP",
      `-iTCP:${accountConfig(account).port}`,
      "-sTCP:LISTEN",
      "-t",
    ]);
    if (Number(stdout.trim()) === pid) return true;
  }
  throw new MuseError("upstream_error", "Chrome port/profile ownership mismatch");
}
async function connect(account: string) {
  const existing = clients.get(account);
  if (existing?.isConnected()) return existing;
  const browser = await chromium.connectOverCDP(endpoint(account), { timeout: 10000 });
  clients.set(account, browser);
  return browser;
}
export async function disconnect(account: string) {
  const browser = clients.get(account);
  clients.delete(account);
  if (browser?.isConnected()) await browser.close();
}
async function stop(account: string) {
  const browser = await connect(account);
  try {
    await (await browser.newBrowserCDPSession()).send("Browser.close");
  } catch (error) {
    if (!(error instanceof Error && /closed|disconnected/i.test(error.message))) throw error;
  } finally {
    await disconnect(account);
  }
  const end = Date.now() + 15000;
  while ((await lockPid(account)) || (await cdpUp(account))) {
    if (Date.now() > end) throw new MuseError("upstream_error", "Chrome close timeout");
    await delay(200);
  }
}
export async function closeChrome(account: string) {
  if (await owned(account)) await stop(account);
  for (const file of ["login-open", "chrome-mode", "reaper.pid"])
    await rm(join(accountDir(account), file), { force: true });
}
async function launch(account: string, mode: Mode) {
  const { profile, port } = accountConfig(account);
  await mkdir(profile, { recursive: true, mode: 0o700 });
  await mkdir(accountDir(account), { recursive: true, mode: 0o700 });
  const child = spawn(
    loadConfig().chromePath,
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-blink-features=AutomationControlled",
      "--mute-audio",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--window-size=1280,900",
      mode === "headless" ? "--headless=new" : "--new-window",
      "about:blank",
    ],
    { detached: true, stdio: "ignore" },
  );
  let failed: Error | undefined;
  child.once("error", (error) => {
    failed = error;
  });
  child.unref();
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (failed) throw failed;
    if ((await cdpUp(account)) && (await owned(account))) {
      await writeFile(join(accountDir(account), "chrome-mode"), mode, { mode: 0o600 });
      ensureReaper(account);
      return connect(account);
    }
    await delay(250);
  }
  throw new MuseError("upstream_error", "Chrome launch timeout");
}
export function defaultContext(browser: Browser) {
  const context = browser.contexts()[0];
  if (!context) throw new MuseError("upstream_error", "Chrome default context missing");
  return context;
}
export async function openChrome(account: string, wanted?: Mode) {
  if (!(await owned(account)))
    return launch(account, wanted ?? (loadConfig().headless ? "headless" : "headed"));
  ensureReaper(account);
  const current = await connect(account);
  if (!wanted || marker(account, "chrome-mode") === wanted) return current;
  // Only carry this profile's Muse cookies in memory across its own mode switch.
  const cookies = await defaultContext(current).cookies(origin);
  await stop(account);
  const next = await launch(account, wanted);
  if (cookies.length) await defaultContext(next).addCookies(cookies);
  return next;
}
export function withChrome<T>(account: string, task: () => Promise<T>, signal?: AbortSignal) {
  return withLock(
    accountDir(account),
    async () => {
      try {
        return await task();
      } finally {
        await disconnect(account);
      }
    },
    signal,
  );
}
export async function activePage(account: string, mode: Mode = "headless") {
  const context = defaultContext(await openChrome(account, mode));
  const page =
    context.pages().find((p) => p.url().startsWith(`${origin}/`) || p.url() === "about:blank") ??
    (await context.newPage());
  page.setDefaultTimeout(15000);
  return page;
}
