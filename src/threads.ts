import { randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { z } from "zod";
import { accountName, readJson, resolveAccount } from "./accounts.ts";
import { activePage, origin, withChrome } from "./browser.ts";
import { loadConfig } from "./config.ts";
import {
  latest,
  manifest,
  outputKind as kindSchema,
  saveJob,
  timestampLatest,
  threadId as threadSchema,
  type Job,
  type Media,
} from "./jobs.ts";
import { classifyThreadState, inspectThreadState, navigate } from "./muse-driver.ts";
import { hasCode } from "./queue.ts";
import { redactSecrets } from "./result.ts";

export const listInput = z.object({
  account: accountName.optional(),
  query: z.string().trim().optional(),
  limit: z.number().int().min(1).max(50).default(30),
  includeActivity: z.boolean().default(true),
});
export const adoptInput = z.object({
  account: accountName.optional(),
  threadId: threadSchema,
  name: z.string().trim().min(1).optional(),
  outputKind: kindSchema.default("both"),
});
type Adoption = z.output<typeof adoptInput> & { readonly account: string };

export function parseSidebarRowLabel(raw: string) {
  const label = raw.trim();
  const ageHint =
    label.match(
      /(?:\d+\s*[smhdw]|\d+\s*(?:초|분|시간|일|주|개월|년)(?:\s*전)?|방금(?:\s*전)?|어제|오늘|just now|yesterday|today)$/i,
    )?.[0] ?? "";
  return { title: label.slice(0, label.length - ageHint.length).trim(), ageHint };
}
// Heuristic pending a live running-row capture; adoption checks actual thread controls.
export function isRunningStatusText(statusText: string) {
  return (
    statusText.trim() !== "" && /중|running|generating|working|thinking|진행/i.test(statusText)
  );
}

export function indexLocalJobs(mediaDir: string): Map<string, Job> {
  const runs = join(mediaDir, "runs");
  const jobs = new Map<string, Job>();
  const times = new Map<string, number>();
  let directories;
  try {
    directories = readdirSync(runs, { withFileTypes: true });
  } catch (error) {
    if (hasCode(error, "ENOENT")) return jobs;
    throw error;
  }
  for (const dir of directories) {
    if (!dir.isDirectory()) continue;
    const path = join(runs, dir.name, "manifest.json");
    try {
      const parsed = manifest.safeParse(readJson(path));
      if (!parsed.success) continue;
      const job = parsed.data;
      const key = `${job.account}:${job.threadId}`;
      const prior = jobs.get(key);
      const time = statSync(path).mtimeMs;
      if (prior) {
        const order =
          Date.parse(latest(job).submittedAt) - Date.parse(latest(prior).submittedAt) ||
          time - (times.get(key) ?? 0) ||
          job.jobId.localeCompare(prior.jobId);
        if (order <= 0) continue;
      }
      jobs.set(key, job);
      times.set(key, time);
    } catch (error) {
      if (error instanceof SyntaxError || (error instanceof Error && "code" in error)) continue;
      throw error;
    }
  }
  return jobs;
}

export function buildAdoptedJob(
  input: Adoption & {
    readonly running: boolean;
    readonly currentMedia: Media[];
    readonly lastMessage: string;
    readonly submittedAt: string;
  },
): Job {
  const { account, threadId, running, currentMedia, submittedAt, outputKind } = input;
  const turn = {
    prompt: "",
    adopted: true,
    outputKind,
    submittedAt,
    referenceFiles: [],
    baselineMedia: running ? currentMedia : [],
    media: running ? [] : currentMedia,
    lastMessage: redactSecrets(input.lastMessage),
  };
  const job: Job = {
    jobId: randomUUID(),
    createdAt: submittedAt,
    account,
    threadId,
    source: "external",
    name: redactSecrets(input.name ?? threadId),
    turns: [{ ...turn, status: classifyThreadState({ ...turn, running }) }],
  };
  return timestampLatest(job, submittedAt);
}

export async function adoptThread(input: z.output<typeof adoptInput>, signal: AbortSignal) {
  const account = resolveAccount(input.account);
  const threadId = threadSchema.parse(input.threadId);
  return withChrome(
    account,
    async () => {
      const existing = indexLocalJobs(loadConfig().mediaDir).get(`${account}:${threadId}`);
      const submittedAt = new Date().toISOString();
      const inspection = existing
        ? latest(existing)
        : {
            submittedAt,
            outputKind: input.outputKind,
            adopted: true,
            baselineMedia: [],
            prompt: "",
          };
      const { running, ...state } = await inspectThreadState({
        ...inspection,
        threadId,
        page: await activePage(account),
      });
      const job =
        existing ??
        buildAdoptedJob({
          ...input,
          account,
          submittedAt,
          running,
          currentMedia: state.media,
          lastMessage: state.lastMessage,
        });
      const turn = latest(job);
      if (!existing) saveJob(job);
      else if (turn.status !== "done" && turn.status !== "failed") {
        Object.assign(turn, state);
        saveJob(timestampLatest(job));
      }
      return {
        jobId: job.jobId,
        account,
        threadId,
        adopted: !existing,
        running,
        status: turn.status,
        mediaCount: turn.media.length,
        lastMessage: redactSecrets(turn.lastMessage ?? ""),
      };
    },
    signal,
  );
}

async function resolveRow(page: Page, row: Locator, main: boolean) {
  const before = new URL(page.url()).pathname;
  const matches = (url: URL) =>
    url.origin === origin &&
    (main ? url.pathname === "/" : /^\/thread\/[\da-f-]{36}$/i.test(url.pathname));
  if ((await row.getAttribute("aria-current")) !== "page" || !matches(new URL(page.url()))) {
    await row.locator("p").first().click();
    await page.waitForURL((url) => matches(url) && (main || url.pathname !== before));
  }
  return main ? "main" : threadSchema.parse(new URL(page.url()).pathname.split("/")[2]);
}

async function activityLabels(page: Page) {
  const tab = page.getByRole("button", { name: /^(활동|Activity)$/i, pressed: true });
  const panel = tab.locator("xpath=ancestor::*[.//h3][1]");
  const cards = panel.getByRole("button", { name: /\d{1,2}:\d{2}/ }).filter({ visible: true });
  const labels = await cards.evaluateAll((nodes) =>
    nodes
      .slice(0, 20)
      .map(
        (node) =>
          node.getAttribute("aria-label") ||
          (node instanceof HTMLElement ? node.innerText : node.textContent) ||
          "",
      ),
  );
  return labels.map((text) => redactSecrets(text.trim().replace(/\s*\n\s*/g, " · ")).slice(0, 200));
}

export async function listThreads(input: z.output<typeof listInput>, signal: AbortSignal) {
  const account = resolveAccount(input.account);
  const query = input.query?.toLowerCase() ?? "";
  return withChrome(
    account,
    async () => {
      const page = await activePage(account);
      await navigate(page, "main");
      const nav = page.getByRole("navigation", { name: /사이드 채팅|Side chats/i });
      const rows = nav.locator('[data-testid="hatch-thread-row"][role="button"]');
      await rows.first().waitFor();
      const snapshot = await rows.evaluateAll((nodes) =>
        nodes.map((node, index) => {
          const copy = node.cloneNode(true);
          const status = node.querySelector('span[role="status"].sr-only')?.textContent ?? "";
          if (copy instanceof Element)
            copy.querySelectorAll('button,[role="status"]').forEach((el) => el.remove());
          return { index, status, raw: copy.textContent ?? "" };
        }),
      );
      const jobs = indexLocalJobs(loadConfig().mediaDir);
      const activity = input.includeActivity ? await activityLabels(page) : undefined;
      const threads = [];
      for (const { index, raw, status } of snapshot) {
        signal.throwIfAborted();
        const { title, ageHint } = parseSidebarRowLabel(raw);
        if (!title.toLowerCase().includes(query)) continue;
        const threadId = await resolveRow(page, rows.nth(index), index === 0);
        const jobId = jobs.get(`${account}:${threadId}`)?.jobId;
        threads.push({
          threadId,
          title: redactSecrets(title),
          ageHint,
          statusText: redactSecrets(status.trim()),
          running: isRunningStatusText(status),
          jobId,
        });
        if (threads.length === input.limit) break;
      }
      return { account, threads, ...(activity ? { activity } : {}) };
    },
    signal,
  );
}
