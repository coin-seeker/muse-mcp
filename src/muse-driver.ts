import { rm, writeFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { errors, type BrowserContext, type Page } from "playwright";
import { accountDir, registerAccount, sharedUpdate } from "./accounts.ts";
import {
  activePage,
  closeChrome,
  origin,
  readAuthCookies,
  statusCache,
  withChrome,
} from "./browser.ts";
import {
  threadId as threadSchema,
  latest,
  readJob,
  saveJob,
  timestampLatest,
  diffMedia,
  type Turn,
} from "./jobs.ts";
import { MuseError, redactSecrets } from "./result.ts";
import { logMedia } from "./media.ts";
export { listThreadMedia, pullThreadMedia } from "./media.ts";
export { diffMedia };

function composer(page: Page) {
  return page.getByRole("textbox", { name: /메시지 보내기|Send a message/i }).first();
}
export async function ensureLoggedIn(page: Page, context: BrowserContext) {
  if ((await readAuthCookies(context)).loggedIn && page.url().startsWith(`${origin}/`)) {
    try {
      await composer(page).waitFor();
      return;
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
    }
  }
  throw new MuseError("not_logged_in", "Muse login required");
}
export async function runLogin(account: string, timeoutSec: number, signal: AbortSignal) {
  const registration = await sharedUpdate(() => registerAccount(account));
  const path = join(accountDir(account), "login-open");
  return withChrome(
    account,
    async () => {
      await writeFile(path, String(process.pid), { mode: 0o600 });
      try {
        const page = await activePage(account, "headed");
        const end = Date.now() + timeoutSec * 1000;
        signal.throwIfAborted();
        await page.goto(origin, { waitUntil: "commit" });
        while (Date.now() < end && !page.isClosed()) {
          signal.throwIfAborted();
          if (
            (await readAuthCookies(page.context())).loggedIn &&
            page.url().startsWith(`${origin}/`) &&
            (await composer(page).isVisible())
          ) {
            const next = await activePage(account);
            const auth = await readAuthCookies(next.context());
            if (!auth.loggedIn) throw new MuseError("not_logged_in", "Login did not persist");
            await statusCache.save(account, { ...auth, checkedAt: new Date().toISOString() });
            return { ...registration, ...auth, emailMasked: null };
          }
          await delay(500, undefined, { signal });
        }
        throw page.isClosed()
          ? new MuseError("cancelled", "cancelled")
          : new MuseError("login_timeout", "Login timed out");
      } catch (error) {
        await closeChrome(account);
        throw error;
      } finally {
        await rm(path, { force: true });
      }
    },
    signal,
  ).catch((error: unknown) => {
    if (signal.aborted) throw new MuseError("cancelled", "cancelled");
    throw error;
  });
}
export async function navigate(page: Page, id = "main") {
  const url =
    id === "main" ? `${origin}/` : `${origin}/thread/${id === "new" ? id : threadSchema.parse(id)}`;
  const changed = page.url() !== url || id === "new";
  if (changed) await page.goto(url, { waitUntil: "domcontentloaded" });
  await ensureLoggedIn(page, page.context());
  const log = page.getByRole("log").first();
  await log.waitFor({ state: "attached" });
  if (id !== "new")
    await log
      .locator("p,button")
      .first()
      .waitFor({ state: "attached", timeout: 5000 })
      .catch((error: unknown) => {
        if (!(error instanceof errors.TimeoutError)) throw error;
      });
  // Muse renders message text before hydrating media. Wait for a quiet log on thread changes.
  if (changed && id !== "new")
    await log.evaluate(
      (node) =>
        new Promise<void>((resolve) => {
          const finish = () => {
            observer.disconnect();
            clearTimeout(timer);
            clearTimeout(bound);
            resolve();
          };
          let timer = setTimeout(finish, 1200);
          const bound = setTimeout(finish, 5000);
          const observer = new MutationObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(finish, 1200);
          });
          observer.observe(node, { childList: true, subtree: true });
        }),
    );
}
type Submit = {
  readonly page: Page;
  readonly threadId?: string;
  readonly prompt: string;
  readonly referenceFiles: string[];
};
export async function submitGeneration({ page, threadId, prompt, referenceFiles }: Submit) {
  await navigate(page, threadId ?? "new");
  const baselineMedia = await logMedia(page);
  if (referenceFiles.length) {
    await page.locator('input[type="file"]').first().setInputFiles(referenceFiles);
    await page
      .getByRole("button", { name: /^(첨부 파일 삭제|remove attachment)$/i })
      .nth(referenceFiles.length - 1)
      .waitFor({ state: "attached" });
    for (const file of referenceFiles)
      await page
        .getByRole("img", { name: basename(file), exact: true })
        .or(page.getByText(basename(file), { exact: true }))
        .last()
        .waitFor({ state: "attached" });
  }
  await composer(page).fill(prompt);
  await composer(page).press("Enter");
  if (!threadId)
    await page.waitForURL(/^https:\/\/muse\.ai\/thread\/[\da-f-]{36}/i, { timeout: 20000 });
  return {
    threadId: threadSchema.parse(new URL(page.url()).pathname.split("/")[2]),
    baselineMedia,
  };
}
type Snapshot = Pick<Turn, "outputKind" | "media" | "lastMessage" | "submittedAt"> & {
  readonly adopted?: boolean;
  readonly running: boolean;
  readonly now?: number;
};
export function classifyThreadState({
  adopted,
  outputKind,
  media,
  lastMessage = "",
  submittedAt,
  running,
  now = Date.now(),
}: Snapshot): Turn["status"] {
  const image = media.some((m) => m.kind === "image");
  const video = media.some((m) => m.kind === "video");
  if (adopted === true) {
    if (running) {
      if (outputKind === "video") return "generating_video";
      return outputKind === "both" && image ? "image_ready" : "generating_image";
    }
    if (media.length) return "done";
    if (/한도|\blimit\b|업그레이드|upgrade|토큰이 부족/i.test(lastMessage)) return "quota_blocked";
    return "awaiting_input";
  }
  if ((image || outputKind === "video") && (video || outputKind === "image")) return "done";
  if (now - Date.parse(submittedAt) >= 1800000) return "failed";
  if (!running) {
    if (/한도|\blimit\b|업그레이드|upgrade|토큰이 부족/i.test(lastMessage)) return "quota_blocked";
    if (
      !/만들고 있|생성 중|작업 중|in progress|working on|generating/i.test(lastMessage) &&
      /[?？]$|골라|선택해|choose|pick one/i.test(lastMessage)
    )
      return "awaiting_input";
  }
  if (outputKind === "both" && image) return "image_ready";
  return outputKind === "video" ? "generating_video" : "generating_image";
}
type Inspection = Pick<Turn, "baselineMedia" | "outputKind" | "submittedAt" | "prompt"> & {
  readonly adopted?: boolean;
  readonly page: Page;
  readonly threadId: string;
};
export async function inspectThreadState(input: Inspection) {
  const { page, threadId, baselineMedia } = input;
  await navigate(page, threadId);
  const running =
    (await page.getByRole("button", { name: /^(작업 중지|중지|Stop)$/i }).count()) > 0 ||
    (await page.locator('[aria-busy="true"]').count()) > 0;
  const media = diffMedia(await logMedia(page), baselineMedia);
  const text = (await page.getByRole("log").locator("p").allTextContents()).at(-1)?.trim() ?? "";
  const lastMessage = text === input.prompt.trim() ? "" : redactSecrets(text);
  const status = classifyThreadState({ ...input, running, media, lastMessage });
  const error = status === "failed" ? "timeout" : undefined;
  return { running, status, media, lastMessage, error };
}
export async function checkJob(
  input: { readonly jobId: string; readonly waitSec: number; readonly includeMedia: boolean },
  signal: AbortSignal,
) {
  const { jobId, waitSec, includeMedia } = input;
  const { account, threadId } = readJob(jobId);
  const end = Date.now() + waitSec * 1000;
  let snapshot = latest(readJob(jobId));
  try {
    while (!signal.aborted) {
      snapshot = await withChrome(
        account,
        async () => {
          const job = readJob(jobId);
          const turn = latest(job);
          if (turn.status === "done" || turn.status === "failed") return turn;
          const { status, media, lastMessage, error } = await inspectThreadState({
            ...turn,
            threadId,
            page: await activePage(account),
          });
          Object.assign(turn, { status, media, lastMessage, error });
          saveJob(timestampLatest(job));
          return turn;
        },
        signal,
      );
      if (
        ["done", "failed", "quota_blocked", "awaiting_input"].includes(snapshot.status) ||
        Date.now() >= end
      )
        break;
      await delay(Math.min(5000, end - Date.now()), undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  const { status, lastMessage, error } = snapshot;
  const media = includeMedia ? snapshot.media : undefined;
  return { account, jobId, threadId, status, lastMessage, error, media };
}
