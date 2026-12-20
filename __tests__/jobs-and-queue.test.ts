import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { chmod, readFile, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { generate, iterate } from "../server.ts";
import { accountDir } from "../src/accounts.ts";
import { copyReferences, jobDir, latest, readJob, saveJob, type Turn } from "../src/jobs.ts";
import { classifyThreadState, diffMedia } from "../src/muse-driver.ts";
import { acquireLock, withLock } from "../src/queue.ts";
import { failure, MuseError, redactSecrets, success } from "../src/result.ts";
import { buildAdoptedJob } from "../src/threads.ts";
import { sandbox } from "./sandbox.ts";

it("MUSE-REF-1: copies supported image signatures privately", async () => {
  using env = sandbox();
  const images = [
    Buffer.from("89504e470d0a1a0a", "hex"),
    Buffer.from("ffd8ff", "hex"),
    Buffer.from("RIFF1234WEBP"),
    Buffer.from("GIF87a"),
    Buffer.from("GIF89a"),
  ];
  const paths = images.map((_, i) => join(env.root, `image-${i}`));
  for (const [i, path] of paths.entries()) {
    await writeFile(path, images[i]);
    await chmod(path, 0o644);
  }
  const copies = await copyReferences(randomUUID(), paths);
  expect(copies).toHaveLength(images.length);
  for (const [i, copy] of copies.entries()) {
    expect(await readFile(copy)).toEqual(images[i]);
    expect(statSync(copy).mode & 0o777).toBe(0o600);
  }
});

it("MUSE-REF-2: rejects a bad reference before staging any part of the batch", async () => {
  using env = sandbox();
  const valid = join(env.root, "valid.gif");
  const large = join(env.root, "large.gif");
  await writeFile(valid, "GIF89a");
  await writeFile(large, "GIF89a");
  await truncate(large, 20 * 1024 * 1024 + 1);
  const invalid = [join(env.root, "missing"), env.root, large];
  for (const data of ["", "text", "PK\x03\x04", "RIFF1234WAVE"]) {
    const file = join(env.root, `${invalid.length}.png`);
    await writeFile(file, data);
    invalid.push(file);
  }
  for (const file of invalid) {
    const id = randomUUID();
    const result = copyReferences(id, [valid, file]);
    await expect(result).rejects.toBeInstanceOf(MuseError);
    await expect(result).rejects.toMatchObject({ code: "invalid_argument" });
    expect(existsSync(jobDir(id))).toBe(false);
  }
});

it("lets sub run while main holds its lock and serializes the next main request", async () => {
  using env = sandbox();
  const main = accountDir("main");
  const events: string[] = [];
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const first = withLock(main, async () => {
    entered.resolve();
    await release.promise;
    events.push("released");
  });
  await entered.promise;
  const next = withLock(main, async () => events.push("next"));
  try {
    await withLock(accountDir("sub"), async () => events.push("sub"));
    await expect(acquireLock(main, { timeoutMs: 0 })).rejects.toMatchObject({ code: "busy" });
    expect(events).toEqual(["sub"]);
  } finally {
    release.resolve();
    await Promise.all([first, next]);
  }
  expect(events).toEqual(["sub", "released", "next"]);
});

const image = { kind: "image", name: "sun" } as const;
const video = { kind: "video", name: "sun" } as const;
const submittedAt = "2026-12-18T00:00:00.000Z";
it("persists private manifests with the original turn and appended iteration", () => {
  using env = sandbox();
  const jobId = randomUUID();
  const first: Turn = {
    prompt: "sun",
    outputKind: "image",
    referenceFiles: [],
    submittedAt,
    baselineMedia: [],
    media: [image],
    status: "done",
  };
  const job = { jobId, threadId: randomUUID(), name: "dawn", account: "sub", turns: [first] };
  saveJob(job);
  const prior = readJob(jobId);
  expect(prior.createdAt).toBeUndefined();
  expect(prior.updatedAt).toBeUndefined();
  expect(latest(prior).finishedAt).toBeUndefined();
  expect(latest(prior).assets).toBeUndefined();
  const next: Turn = {
    ...first,
    prompt: "brighter",
    media: [],
    baselineMedia: [image],
    status: "generating_image",
  };
  prior.turns.push(next);
  saveJob(prior);
  const saved = readJob(jobId);
  expect(saved).toEqual({ ...job, source: "mcp", turns: [first, next] });
  expect(latest(saved)).toEqual(next);
  expect(statSync(join(env.root, "media", "runs", jobId, "manifest.json")).mode & 0o777).toBe(
    0o600,
  );
});

it("redacts email, cookie and authorization values from success and nested failure payloads", () => {
  const mail = success({
    title: "QA qa@example.org",
    activity: ["qa@example.org"],
    lastMessage: "mail qa@example.org",
  });
  expect(mail.content[0].text).not.toContain("qa@example.org");
  expect(mail.content[0].text).toContain("qa••••");
  expect(redactSecrets("qa@example.org")).toBe("qa••••");
  const details = {
    nested: [
      "Cookie: other=hidden1",
      "hatch_sess=hidden2",
      "hatch_native_auth_device=hidden3",
      "Bearer hidden4",
    ],
  };
  for (const result of [
    success(details),
    failure(new MuseError("busy", "Authorization: hidden5", details)),
  ]) {
    const text = result.content[0]?.text;
    expect(text).toContain("[redacted]");
    expect(text).not.toContain("hidden");
  }
});

it("muse_generate rejects wait:true before account selection", async () => {
  using env = sandbox();
  const result = generate(
    { prompt: "sun", name: "dawn", outputKind: "image", wait: true, account: "missing" },
    new AbortController().signal,
  );
  await expect(result).rejects.toMatchObject({
    code: "invalid_argument",
    message: expect.stringContaining("wait:true"),
  });
});

it("muse_iterate rejects wait:true before reading a job", async () => {
  using env = sandbox();
  const result = iterate(
    { prompt: "sun", jobId: randomUUID(), wait: true },
    new AbortController().signal,
  );
  await expect(result).rejects.toMatchObject({
    code: "invalid_argument",
    message: expect.stringContaining("wait:true"),
  });
});

it("rejects iteration of an adopted main thread before opening Chrome", async () => {
  using _env = sandbox();
  const job = buildAdoptedJob({
    account: "main",
    threadId: "main",
    submittedAt,
    outputKind: "image",
    running: false,
    currentMedia: [image],
    lastMessage: "ready",
  });
  expect(job).toMatchObject({ createdAt: submittedAt, updatedAt: submittedAt });
  expect(latest(job).finishedAt).toBe(submittedAt);
  saveJob(job);
  const result = iterate({ jobId: job.jobId, prompt: "sun" }, new AbortController().signal);
  await expect(result).rejects.toMatchObject({
    code: "invalid_argument",
    message: "Cannot iterate main thread; pull-only",
  });
});

it("subtracts baseline multiplicity by kind and keeps new duplicates in log order", () => {
  const current = [image, image, video, image, video, image];
  expect(diffMedia(current, [image, image])).toEqual([video, image, video, image]);
});

const base = {
  submittedAt,
  now: Date.parse(submittedAt) + 1799999,
  running: false,
  outputKind: "video",
  media: [],
} satisfies Parameters<typeof classifyThreadState>[0];
it.each([
  [false, "both", [image], "limit", "done"],
  [false, "video", [], "", "awaiting_input"],
  [false, "image", [], "한도", "quota_blocked"],
  [true, "image", [image], "", "generating_image"],
  [true, "video", [video], "", "generating_video"],
  [true, "both", [image], "", "image_ready"],
] satisfies [boolean, Turn["outputKind"], Turn["media"], string, Turn["status"]][])(
  "classifies adopted running=%s output=%s past timeout",
  (running, outputKind, media, lastMessage, expected) => {
    const state = { submittedAt, now: base.now + 1, running, outputKind, media, lastMessage };
    expect(classifyThreadState({ ...state, adopted: true })).toBe(expected);
  },
);
it.each([
  ["다시 만들고 있어.", "generating_video"],
  ["생성 중인데 잠시 기다릴래?", "generating_video"],
  ["어느 쪽으로 할까요?", "awaiting_input"],
  ["pick one", "awaiting_input"],
  ["주간 한도입니다. 업그레이드할까요?", "quota_blocked"],
] as const)("classifies idle response %s", (lastMessage, expected) => {
  expect(classifyThreadState({ ...base, lastMessage })).toBe(expected);
});
it("ignores unfinished questions while running", () => {
  expect(classifyThreadState({ ...base, running: true, lastMessage: "Choose?" })).toBe(
    "generating_video",
  );
});
it("fails exactly at 30 minutes without the video", () => {
  expect(classifyThreadState({ ...base, now: base.now + 1 })).toBe("failed");
});
it.each([
  { outputKind: "image", media: [], expected: "generating_image" },
  { outputKind: "both", media: [image], expected: "image_ready" },
  { outputKind: "both", media: [video], expected: "generating_image" },
  { outputKind: "both", media: [video, image], expected: "done" },
  { outputKind: "image", media: [image], expected: "done" },
  { outputKind: "video", media: [video], expected: "done" },
] satisfies { outputKind: Turn["outputKind"]; media: Turn["media"]; expected: Turn["status"] }[])(
  "classifies %j",
  (row) => {
    expect(classifyThreadState({ ...base, ...row })).toBe(row.expected);
  },
);
