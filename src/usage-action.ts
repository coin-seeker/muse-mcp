import { z } from "zod";
import { errors, type Page, type Response } from "playwright";
import { origin } from "./browser.ts";
import { MuseError } from "./result.ts";

// Muse's settings dialog loads plan and quota data through a Next.js Server Action.
// Its action ID changes per deploy, so the request is recognized by its body instead.
const actionBody = z.tuple([z.looseObject({ includeAgreement: z.boolean() })]).rest(z.unknown());
const subscription = z.object({
  tier: z.object({ name: z.string() }),
  usage: z.object({
    percentUsed: z.number().min(0).max(100),
    resetsAt: z.number().positive(),
    quotaStatus: z.string(),
  }),
  topupBalance: z.number().int().min(0),
  topupTotal: z.number().int().min(0),
});
const rscLine = /^[0-9a-z]+:(\{.*)$/i;
// The action reports top-up balance in a raw unit; Muse's own settings screen shows
// 25 tokens per unit (e.g. 1,240,000,000 -> "310억"), so values are returned in UI tokens.
const TOKENS_PER_TOPUP_UNIT = 25;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}
function hasSubscription(value: unknown): value is { readonly subscription: unknown } {
  return typeof value === "object" && value !== null && "subscription" in value;
}
export function parseUsageActionResponse(body: string) {
  const payload = body
    .split("\n")
    .map((line) => rscLine.exec(line)?.[1])
    .filter((json) => json !== undefined)
    .map(parseJson)
    .find(hasSubscription);
  if (!payload)
    throw new MuseError("usage_parse_failed", "No subscription in Muse settings response");
  const parsed = subscription.safeParse(payload.subscription);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new MuseError("usage_parse_failed", `Unexpected Muse subscription shape: ${issues.join("; ")}`);
  }
  const { tier, usage, topupBalance, topupTotal } = parsed.data;
  return {
    tierName: tier.name,
    weeklyPct: usage.percentUsed,
    weeklyResetsAt: new Date(usage.resetsAt * 1000).toISOString(),
    quotaStatus: usage.quotaStatus,
    extraTokensPct:
      topupTotal > 0
        ? Math.min(100, Math.max(0, ((topupTotal - topupBalance) / topupTotal) * 100))
        : null,
    extraTokensRemaining: topupBalance * TOKENS_PER_TOPUP_UNIT,
    topupTotal: topupTotal * TOKENS_PER_TOPUP_UNIT,
  };
}
function isUsageAction(res: Response) {
  const request = res.request();
  if (request.method() !== "POST" || new URL(res.url()).origin !== origin) return false;
  return actionBody.safeParse(parseJson(request.postData() ?? "")).success;
}
async function openSettings(page: Page) {
  try {
    // Promise.all keeps the waiter's rejection handled even if the trigger throws first.
    const [response] = await Promise.all([
      page.waitForResponse(isUsageAction, { timeout: 3000 }),
      page.keyboard.press("Meta+,"),
    ]);
    return response;
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
  }
  const [response] = await Promise.all([
    page.waitForResponse(isUsageAction),
    (async () => {
      await page.getByRole("button", { name: /^(설정|Settings)$/i }).click();
      await page.getByRole("menuitem", { name: /^(설정|Settings)/i }).click();
    })(),
  ]);
  return response;
}
export async function fetchAccountUsage(page: Page) {
  try {
    const response = await openSettings(page);
    if (!response.ok())
      throw new MuseError("upstream_error", `Muse settings action HTTP ${response.status()}`);
    return parseUsageActionResponse(await response.text());
  } finally {
    await page.keyboard.press("Escape");
  }
}
