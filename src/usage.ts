import { z } from "zod";
import { errors, type Page } from "playwright";
import { accountCache, isRemovableAccount, listAccounts, resolveAccount } from "./accounts.ts";
import { evaluateAccountQuota, routingConfig, selectMuseAccount } from "./account-routing.ts";
import {
  activePage,
  chromeStatus,
  origin,
  readAuthCookies,
  statusCache,
  withChrome,
} from "./browser.ts";
import { ensureLoggedIn } from "./muse-driver.ts";
import { MuseError, redactSecrets } from "./result.ts";
import { olderThanTtl, usageExpired } from "./usage-ttl.ts";

const pct = z.number().min(0).max(100).nullable();
export const usageCache = accountCache(
  "usage.json",
  z.object({
    tierName: z.string().nullable(),
    weeklyPct: pct,
    weeklyResetsAt: z.string().nullable(),
    extraTokensPct: pct,
    extraTokensRemaining: z.number().nullable(),
    checkedAt: z.string(),
    rawText: z.array(z.string()),
  }),
);
function resetDate(text: string, now: Date) {
  const ko = /(\d+)월\s*(\d+)일에 주간 한도가 재설정/.exec(text);
  const en = /resets on ([A-Za-z]+)\s+(\d+)/i.exec(text);
  const month = ko ? Number(ko[1]) : new Date(`${en?.[1]} 1, 2020`).getMonth() + 1;
  const day = Number(ko?.[2] ?? en?.[2]);
  const year =
    now.getFullYear() +
    Number(
      new Date(now.getFullYear(), month - 1, day) <
        new Date(now.getFullYear(), now.getMonth(), now.getDate()),
    );
  const date = new Date(year, month - 1, day);
  if (date.getMonth() + 1 !== month || date.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
const units: Record<string, number> = {
  만: 1e4,
  억: 1e8,
  조: 1e12,
  K: 1e3,
  M: 1e6,
  B: 1e9,
  T: 1e12,
};
type Dialog = {
  readonly tierLabel: string | null;
  readonly weeklyPct: number | null;
  readonly extraLabel: string | null;
  readonly extraPct: number | null;
  readonly text: string;
  readonly now?: Date;
};
export function parseUsageDialogText({
  tierLabel,
  weeklyPct,
  extraPct,
  text,
  now = new Date(),
}: Dialog) {
  const match =
    /토큰\s*([\d.,]+)\s*(만|억|조)?개 남음/.exec(text) ??
    /([\d.,]+)\s*([KMBT])?\s*tokens left/i.exec(text);
  const remaining =
    Number(match?.[1]?.replaceAll(",", "")) * (units[match?.[2]?.toUpperCase() ?? ""] ?? 1);
  const rawText = text
    .split("\n")
    .filter((s) => !s.includes("@"))
    .map((s) => redactSecrets(s.trim()))
    .filter((s) => /주간 한도|resets on|토큰|tokens|%/i.test(s));
  return {
    tierName: tierLabel,
    weeklyPct,
    weeklyResetsAt: resetDate(text, now),
    extraTokensPct: extraPct,
    extraTokensRemaining: Number.isFinite(remaining) ? Math.round(remaining) : null,
    rawText,
  };
}
export async function scrapeAccountUsage(page: Page) {
  const bars = page.getByRole("dialog").getByRole("progressbar");
  await page.keyboard.press("Meta+,");
  try {
    try {
      await bars.nth(1).waitFor({ timeout: 3000 });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      await page.getByRole("button", { name: /^(설정|Settings)$/i }).click();
      await page.getByRole("menuitem", { name: /^(설정|Settings)/i }).click();
      await bars.nth(1).waitFor();
    }
    const data = await bars.evaluateAll(([weekly, extra]) => {
      if (!weekly || !extra) return null;
      let parent = weekly.parentElement;
      while (parent && !parent.contains(extra)) parent = parent.parentElement;
      const value = (el: Element) =>
        el.hasAttribute("aria-valuenow") ? Number(el.getAttribute("aria-valuenow")) : null;
      return {
        tierLabel: weekly.getAttribute("aria-label"),
        weeklyPct: value(weekly),
        extraLabel: extra.getAttribute("aria-label"),
        extraPct: value(extra),
        text: parent?.innerText ?? "",
      };
    });
    if (!data || !/(추가 토큰|Additional tokens)/i.test(data.extraLabel ?? ""))
      throw new MuseError("selector_not_found", "Missing usage bars");
    return parseUsageDialogText(data);
  } finally {
    await page.keyboard.press("Escape");
  }
}
async function refreshOne(account: string, usage: boolean) {
  if ((await chromeStatus(account)).loginWindowOpen) return;
  return withChrome(account, async () => {
    const page = await activePage(account);
    const auth = await readAuthCookies(page.context());
    await statusCache.save(account, { ...auth, checkedAt: new Date().toISOString() });
    if (!usage || !auth.loggedIn) return;
    if (!page.url().startsWith(`${origin}/`))
      await page.goto(origin, { waitUntil: "domcontentloaded" });
    await ensureLoggedIn(page, page.context());
    const values = await scrapeAccountUsage(page);
    await usageCache.save(account, { ...values, checkedAt: new Date().toISOString() });
  });
}
const inflightAll = new Map<string, Promise<Map<string, string>>>();
async function refreshNames(names: string[], usage: boolean) {
  const key = JSON.stringify([names, usage]);
  const running = inflightAll.get(key);
  if (running) return running;
  const errorsByName = new Map<string, string>();
  const pending = Promise.all(
    names.map(async (account) => {
      try {
        await refreshOne(account, usage);
      } catch (error) {
        errorsByName.set(account, error instanceof MuseError ? error.code : "refresh_failed");
      }
    }),
  ).then(() => errorsByName);
  inflightAll.set(key, pending);
  try {
    return await pending;
  } finally {
    inflightAll.delete(key);
  }
}
type Options = {
  readonly account?: string;
  readonly refresh?: boolean;
  readonly includeUsage?: boolean;
};
export async function accountRows({ account, refresh, includeUsage }: Options) {
  const names = account ? [resolveAccount(account)] : listAccounts();
  const failures = refresh ? await refreshNames(names, !!includeUsage) : undefined;
  const statuses = statusCache.read();
  const usage = usageCache.read();
  return Promise.all(
    names.map(async (name) => {
      const auth = statuses[name];
      const current = await chromeStatus(name);
      const error = failures?.get(name);
      const loggedIn =
        !!auth?.loggedIn && (!auth.expiresAt || Date.parse(auth.expiresAt) > Date.now());
      const stale = !!error || current.loginWindowOpen || olderThanTtl(auth, Date.now());
      return {
        account: name,
        removable: isRemovableAccount(name),
        ...current,
        loggedIn,
        expiresAt: auth?.expiresAt ?? null,
        emailMasked: null,
        stale,
        checkedAt: auth?.checkedAt ?? new Date().toISOString(),
        error,
        usage: usage[name],
      };
    }),
  );
}
function recommend(accounts: Awaited<ReturnType<typeof accountRows>>, config = routingConfig()) {
  try {
    return selectMuseAccount({ accounts, config }).account;
  } catch (error) {
    if (!(error instanceof MuseError)) throw error;
    return null;
  }
}
export async function accountReport(options: Options) {
  const rows = await accountRows(options);
  return {
    serverVersion: "0.1.0",
    checkedAt: new Date().toISOString(),
    recommended: recommend(rows),
    accounts: rows.map(({ usage, ...row }) => ({
      ...row,
      usage: options.includeUsage ? usage : undefined,
    })),
  };
}
export async function usageReport(options: Options) {
  const config = routingConfig();
  const names = options.account ? [resolveAccount(options.account)] : listAccounts();
  const refresh =
    options.refresh ?? usageExpired(names, statusCache.read(), usageCache.read(), Date.now());
  const rows = await accountRows({ ...options, refresh, includeUsage: true });
  const checkedAt = new Date().toISOString();
  return {
    checkedAt,
    recommended: recommend(rows, config),
    accounts: rows.map((row) => {
      const { account, loggedIn, loginWindowOpen, usage, error, stale } = row;
      const { blocked, blockedScope } = evaluateAccountQuota(
        usage,
        loggedIn,
        loginWindowOpen,
        config.extraTokensPolicy,
        config.thresholds.weeklyPct,
      );
      return {
        account,
        loggedIn,
        expiresAt: row.expiresAt,
        loginWindowOpen,
        removable: row.removable,
        tierName: usage?.tierName ?? null,
        weeklyPct: usage?.weeklyPct ?? null,
        weeklyResetsAt: usage?.weeklyResetsAt ?? null,
        extraTokensPct: usage?.extraTokensPct ?? null,
        extraTokensRemaining: usage?.extraTokensRemaining ?? null,
        checkedAt: usage?.checkedAt ?? checkedAt,
        blocked,
        blockedScope,
        error,
        stale: stale || !loggedIn || olderThanTtl(usage, Date.now()),
      };
    }),
  };
}
