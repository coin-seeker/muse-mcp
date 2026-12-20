import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { runLogout, runRemoveAccount } from "./src/account-actions.ts";
import { accountName, listAccounts, resolveAccount } from "./src/accounts.ts";
import { routingConfig, selectMuseAccount } from "./src/account-routing.ts";
import { withChrome, activePage, closeChrome } from "./src/browser.ts";
import { loadConfig } from "./src/config.ts";
import {
  copyReferences,
  jobDir,
  latest,
  outputKind,
  readJob,
  saveJob,
  threadId,
  type Turn,
} from "./src/jobs.ts";
import {
  checkJob,
  listThreadMedia,
  pullThreadMedia,
  runLogin,
  submitGeneration,
} from "./src/muse-driver.ts";
import { archiveAndRecordPulledAssets } from "./src/pull-archive.ts";
import { failure, MuseError, success } from "./src/result.ts";
import { adoptInput, adoptThread, listInput, listThreads } from "./src/threads.ts";
import { accountReport, accountRows, usageReport } from "./src/usage.ts";

const server = new McpServer({ name: "muse", version: "0.1.0" });
function register<S extends z.ZodRawShape>(
  name: string,
  description: string,
  inputSchema: S,
  task: (input: z.output<z.ZodObject<S>>, signal: AbortSignal) => Promise<unknown>,
) {
  server.registerTool<z.ZodRawShape, z.ZodRawShape>(
    name,
    { description, inputSchema },
    async (input, extra) => {
      try {
        return success(await task(z.object(inputSchema).parse(input), extra.signal));
      } catch (error) {
        return failure(
          error instanceof Error ? error : new MuseError("upstream_error", "Muse request failed"),
        );
      }
    },
  );
  return task;
}
const account = accountName.optional();
const refresh = z.boolean().optional();
const jobId = z.string().min(1);
const request = { account, threadId: threadId.optional() };
const generation = {
  prompt: z.string().trim().min(1),
  referenceFiles: z.array(z.string().min(1)).optional(),
  wait: z.boolean().optional(),
};
register(
  "muse_accounts",
  "Account sign-in status and the recommended account. Pass refresh to update.",
  { account, refresh, includeUsage: z.boolean().optional() },
  accountReport,
);
register(
  "muse_login",
  "Operator only. Opens a visible sign-in window and waits for the human to finish signing in.",
  { account: accountName, timeoutSec: z.number().int().min(30).max(290).default(240) },
  (input, signal) => runLogin(input.account, input.timeoutSec, signal),
);
register(
  "muse_logout",
  "Operator only. Signs out of the given Muse account.",
  { account: accountName },
  (input) => runLogout(input.account),
);
register(
  "muse_remove_account",
  "Operator only. Removes an added account's registration and its dedicated Chrome profile.",
  { account: accountName },
  (input) => runRemoveAccount(input.account),
);
register(
  "muse_usage",
  "Weekly usage, extra tokens and exact reset time. Without refresh, only a cache older than 5 minutes is refreshed.",
  { account, refresh },
  usageReport,
);
function checkWait(wait?: boolean) {
  if (wait) throw new MuseError("invalid_argument", "wait:true is forbidden; poll with muse_check");
}
type Submission = {
  readonly jobId: string;
  readonly account: string;
  readonly name: string;
  readonly prompt: string;
  readonly outputKind: Turn["outputKind"];
  readonly referenceFiles?: string[];
  readonly iterate: boolean;
};
async function submit(input: Submission) {
  const { jobId, account, name, prompt, outputKind } = input;
  return withChrome(account, async () => {
    const prior = input.iterate ? readJob(jobId) : undefined;
    const referenceFiles = await copyReferences(jobId, input.referenceFiles ?? []);
    const page = await activePage(account);
    const submittedAt = new Date().toISOString();
    const { threadId, baselineMedia } = await submitGeneration({
      page,
      prompt,
      referenceFiles,
      threadId: prior?.threadId,
    });
    const status = outputKind === "video" ? "generating_video" : "generating_image";
    const turn: Turn = {
      prompt,
      outputKind,
      referenceFiles,
      submittedAt,
      status,
      baselineMedia,
      media: [],
    };
    const turns = [...(prior?.turns ?? []), turn];
    const createdAt = prior?.createdAt ?? submittedAt;
    const source = prior?.source ?? "mcp";
    saveJob({ jobId, name, account, threadId, source, turns, createdAt, updatedAt: submittedAt });
    return { jobId, account, threadId, status };
  });
}
export const generate = register(
  "muse_generate",
  "Submits a generation request in a new side chat. Poll with muse_check.",
  { ...generation, name: z.string().min(1), outputKind, account },
  async (input) => {
    checkWait(input.wait);
    const config = routingConfig();
    const accounts = await accountRows({
      refresh: !input.account && config.autoSelect,
      includeUsage: true,
    });
    const accountSelection = selectMuseAccount({
      accounts,
      requestedAccount: input.account,
      config,
    });
    return {
      ...(await submit({
        ...input,
        jobId: randomUUID(),
        account: accountSelection.account,
        iterate: false,
      })),
      accountSelection,
    };
  },
);
export const iterate = register(
  "muse_iterate",
  "Submits the next revision in the same account and chat.",
  { ...generation, jobId, outputKind: outputKind.optional() },
  async (input) => {
    checkWait(input.wait);
    const job = readJob(input.jobId);
    if (job.threadId === "main")
      throw new MuseError("invalid_argument", "Cannot iterate main thread; pull-only");
    return submit({
      ...input,
      name: job.name,
      account: job.account,
      outputKind: input.outputKind ?? latest(job).outputKind,
      iterate: true,
    });
  },
);
register(
  "muse_check",
  "Waits up to 180 seconds for generation status and new media.",
  {
    jobId,
    waitSec: z.number().int().min(0).max(180).default(0),
    includeMedia: z.boolean().default(true),
  },
  checkJob,
);
register("muse_list_threads", "Lists chats and their activity.", listInput.shape, listThreads);
register("muse_adopt_thread", "Tracks an existing chat as a job.", adoptInput.shape, adoptThread);
register(
  "muse_list_thread_media",
  "Lists media in a chat.",
  { ...request, limit: z.number().int().positive().optional() },
  async (input) => {
    const account = resolveAccount(input.account);
    return withChrome(account, async () => ({
      account,
      threadId: input.threadId ?? "main",
      media: await listThreadMedia({ ...input, page: await activePage(account) }),
    }));
  },
);
register(
  "muse_pull",
  "Downloads original media and verifies its metadata.",
  {
    ...request,
    jobId: jobId.optional(),
    mediaNames: z.array(z.string().min(1)).optional(),
    kind: z.enum(["image", "video", "all"]).default("all"),
    destDir: z.string().min(1).optional(),
  },
  async (input) => {
    const job = input.jobId ? readJob(input.jobId) : undefined;
    const account = resolveAccount(job?.account ?? input.account);
    const threadId = job?.threadId ?? input.threadId ?? "main";
    const destDir =
      input.destDir ??
      (job
        ? join(jobDir(job.jobId), "assets")
        : join(loadConfig().mediaDir, "downloads", account, threadId));
    const mediaNames = input.mediaNames ?? (job ? latest(job).media.map((m) => m.name) : undefined);
    return withChrome(account, async () => {
      const pulled = await pullThreadMedia({
        page: await activePage(account),
        threadId,
        mediaNames,
        kind: input.kind,
        destDir,
        latestOnly: !!job && !input.mediaNames,
      });
      const assets = job
        ? await archiveAndRecordPulledAssets({ jobId: job.jobId, destDir, pulled })
        : pulled;
      return { account, threadId, assets };
    });
  },
);
register("muse_close", "Closes the dedicated Chrome and its idle watcher.", { account }, async (input) => {
  const names = input.account ? [resolveAccount(input.account)] : listAccounts();
  await Promise.all(names.map((name) => withChrome(name, () => closeChrome(name))));
  return { closed: true, accounts: names };
});
if (import.meta.main) await server.connect(new StdioServerTransport());
