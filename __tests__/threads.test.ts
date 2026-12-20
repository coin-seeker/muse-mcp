import { randomUUID } from "node:crypto";
import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "bun:test";
import { atomicWrite } from "../src/accounts.ts";
import { jobDir, latest, readJob, saveJob } from "../src/jobs.ts";
import {
  adoptInput,
  buildAdoptedJob,
  indexLocalJobs,
  isRunningStatusText,
  listInput,
  parseSidebarRowLabel,
} from "../src/threads.ts";
import { sandbox } from "./sandbox.ts";

it.each([
  ["기본 채팅3h", "기본 채팅", "3h"],
  ["  별 만들기16h ", "별 만들기", "16h"],
  ["별 2 시간 전", "별", "2 시간 전"],
  ["Star just now", "Star", "just now"],
  ["Star 3", "Star 3", ""],
  ["별방금 전", "별", "방금 전"],
  ["Star Yesterday", "Star", "Yesterday"],
])("splits sidebar label %s", (raw, title, ageHint) => {
  expect(parseSidebarRowLabel(raw)).toEqual({ title, ageHint });
});

it.each(["진행", "작업 중", " RUNNING ", "Generating", "Working", "thinking"])(
  "detects active sidebar status %s",
  (status) => expect(isRunningStatusText(status)).toBe(true),
);
it.each(["", "  ", "완료", "ready"])("ignores idle sidebar status %s", (status) => {
  expect(isRunningStatusText(status)).toBe(false);
});

it("defaults and bounds list input and limits adoption to valid thread IDs", () => {
  expect(listInput.parse({})).toEqual({ limit: 30, includeActivity: true });
  for (const limit of [0, 2.5, 51]) expect(listInput.safeParse({ limit }).success).toBe(false);
  expect(adoptInput.parse({ threadId: "main" }).outputKind).toBe("both");
  expect(adoptInput.safeParse({ threadId: "new" }).success).toBe(false);
});

const image = { name: "star", kind: "image" } as const;
const input = {
  account: "main",
  threadId: "main",
  outputKind: "both" as const,
  currentMedia: [image],
  submittedAt: "2026-12-19T00:00:00.000Z",
  lastMessage: "mail qa@example.org",
  running: false,
};

it("makes idle media available for pull and masks the stored message", () => {
  const job = buildAdoptedJob(input);
  expect(job.source).toBe("external");
  expect(job.turns).toHaveLength(1);
  expect(latest(job)).toMatchObject({
    adopted: true,
    prompt: "",
    referenceFiles: [],
    baselineMedia: [],
    media: [image],
    status: "done",
    lastMessage: "mail qa••••",
  });
});

it("excludes existing media from a running adoption", () => {
  const job = buildAdoptedJob({ ...input, running: true });
  expect(latest(job)).toMatchObject({
    baselineMedia: [image],
    media: [],
    status: "generating_image",
  });
});

it("reads a legacy manifest with neither source nor adopted", () => {
  using _env = sandbox();
  const job = buildAdoptedJob(input);
  atomicWrite(join(jobDir(job.jobId), "manifest.json"), {
    ...job,
    source: undefined,
    turns: [{ ...latest(job), adopted: undefined }],
  });
  expect(readJob(job.jobId).source).toBe("mcp");
});

it("isolates accounts and picks the latest turn despite newer corrupt or older runs", () => {
  using env = sandbox();
  const mediaDir = join(env.root, "media");
  expect(indexLocalJobs(mediaDir).size).toBe(0);
  const old = buildAdoptedJob(input);
  const updated = buildAdoptedJob(input);
  updated.turns.push({ ...latest(updated), submittedAt: "2026-12-19T01:00:00.000Z" });
  const sub = buildAdoptedJob({ ...input, account: "sub" });
  for (const job of [updated, old, sub]) saveJob(job);
  atomicWrite(join(jobDir(randomUUID()), "manifest.json"), { invalid: true });
  const bad = join(jobDir(randomUUID()), "manifest.json");
  atomicWrite(bad, {});
  writeFileSync(bad, "{");
  const index = indexLocalJobs(mediaDir);
  expect(index.size).toBe(2);
  expect(index.get("main:main")).toEqual(updated);
  expect(index.get("sub:main")).toEqual(sub);
});

it("breaks submission ties by mtime then jobId", () => {
  using env = sandbox();
  const ids = [randomUUID(), randomUUID(), randomUUID()].toSorted();
  for (const [i, jobId] of ids.entries()) {
    saveJob({ ...buildAdoptedJob(input), jobId });
    utimesSync(join(jobDir(jobId), "manifest.json"), 1, i === 2 ? 1 : 2);
  }
  expect(indexLocalJobs(join(env.root, "media")).get("main:main")?.jobId).toBe(ids[1]);
});
