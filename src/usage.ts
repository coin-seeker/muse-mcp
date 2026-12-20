import { z } from "zod";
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
import { MuseError } from "./result.ts";
import { fetchAccountUsage } from "./usage-action.ts";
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
    quotaStatus: z.string().optional(),
    topupTotal: z.number().optional(),
    checkedAt: z.string(),
    // Legacy DOM text; kept optional so caches written by older versions still parse.
    rawText: z.array(z.string()).optional(),
  }),
);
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
    const values = await fetchAccountUsage(page);
    // `rawText: []` keeps the shared cache readable by older servers that still require it.
    await usageCache.save(account, { ...values, rawText: [], checkedAt: new Date().toISOString() });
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
        topupTotal: usage?.topupTotal ?? null,
        quotaStatus: usage?.quotaStatus ?? null,
        checkedAt: usage?.checkedAt ?? checkedAt,
        blocked,
        blockedScope,
        error,
        stale: stale || !loggedIn || olderThanTtl(usage, Date.now()),
      };
    }),
  };
}
