import { ok } from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { expect, it } from "bun:test";
import { jobDir, latest, readJob, saveJob, timestampLatest, type Media } from "../src/jobs.ts";
import { archiveAndRecordPulledAssets as archive } from "../src/pull-archive.ts";
import { sandbox } from "./sandbox.ts";

const submittedAt = "2020-01-01T00:00:00.000Z";
function setup(...media: Media[][]) {
  const jobId = randomUUID();
  const dir = join(jobDir(jobId), "assets");
  mkdirSync(dir, { recursive: true });
  saveJob({
    jobId,
    threadId: "main",
    account: "main",
    name: "sun",
    turns: media.map((items) => ({
      prompt: "sun",
      submittedAt,
      outputKind: "both",
      baselineMedia: [],
      referenceFiles: [],
      status: "done",
      media: items,
    })),
  });
  return { jobId, dir };
}

function download(dir: string, name: string, data = name) {
  const path = join(dir, name);
  const video = name.endsWith(".mp4");
  const kind: Media["kind"] = video ? "video" : "image";
  const posterPath = video ? join(dir, `${parse(name).name}.poster.jpg`) : undefined;
  writeFileSync(path, data);
  chmodSync(path, 0o644);
  if (posterPath) {
    writeFileSync(posterPath, `poster:${data}`);
    chmodSync(posterPath, 0o644);
  }
  return {
    name,
    path,
    posterPath,
    kind,
    byteLen: Buffer.byteLength(data),
    sha256: createHash("sha256").update(data).digest("hex"),
    width: 100,
    height: 80,
    codec: video ? "h264" : "webp",
    durationMs: video ? 1200 : null,
  };
}

it("archives private external downloads without overwriting a video or orphan poster", async () => {
  using env = sandbox();
  const { jobId, dir } = setup([]);
  writeFileSync(join(dir, "clip.mp4"), "original");
  writeFileSync(join(dir, "clip-1.poster.jpg"), "orphan");
  const image = download(env.root, "sun.webp");
  const video = download(env.root, "clip.mp4");
  const pulled = [image, video];

  const returned = await archive({ jobId, destDir: env.root, pulled });

  expect(returned).toEqual(pulled);
  const path = join(dir, "clip-2.mp4");
  const posterPath = join(dir, "clip-2.poster.jpg");
  const job = readJob(jobId);
  ok(job.updatedAt);
  expect(latest(job).assets).toEqual([
    {
      ...image,
      path: join(dir, image.name),
      posterPath: null,
      outputPath: image.path,
      pulledAt: job.updatedAt,
    },
    { ...video, path, posterPath, outputPath: video.path, pulledAt: job.updatedAt },
  ]);
  for (const file of [path, posterPath, join(dir, image.name)])
    expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, "utf8")).toBe(video.name);
  expect(readFileSync(join(dir, image.name), "utf8")).toBe(image.name);
  expect(readFileSync(posterPath, "utf8")).toBe("poster:clip.mp4");
  expect(readFileSync(join(dir, "clip.mp4"), "utf8")).toBe("original");
  expect(readFileSync(join(dir, "clip-1.poster.jpg"), "utf8")).toBe("orphan");
});

it("records an internal download in place with no external output", async () => {
  using _env = sandbox();
  const { jobId, dir } = setup([]);
  const item = download(dir, "clip.mp4");

  await archive({ jobId, destDir: dir, pulled: [item] });

  expect(latest(readJob(jobId)).assets).toMatchObject([{ ...item, outputPath: null }]);
  expect(readdirSync(dir).sort()).toEqual(["clip.mp4", "clip.poster.jpg"]);
  for (const file of readdirSync(dir)) expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
});

it("uses the newest canonical match by kind and falls back to the latest turn", async () => {
  using env = sandbox();
  const image = download(env.root, "sun.webp");
  const other = download(env.root, "moon.webp");
  const { jobId } = setup(
    [image],
    [{ kind: "image", name: "생성된 sun.webp 이미지" }],
    [{ kind: "video", name: image.name }],
  );

  await archive({
    jobId,
    destDir: env.root,
    pulled: [{ ...image, name: "Generated image of sun.webp" }, other],
  });

  expect(readJob(jobId).turns.map((turn) => turn.assets?.map((asset) => asset.sha256))).toEqual([
    undefined,
    [image.sha256],
    [other.sha256],
  ]);
});

it.each([true, false])(
  "reuses a video and refreshes metadata on internal=%s re-pull",
  async (internal) => {
    using env = sandbox();
    const { jobId, dir } = setup([]);
    const job = readJob(jobId);
    const original = download(dir, "clip.mp4");
    const outputPath = join(env.root, "old.mp4");
    latest(job).assets = [{ ...original, outputPath, pulledAt: submittedAt }];
    saveJob(job);
    const destDir = internal ? dir : env.root;
    const duplicate = download(destDir, "clip-1.mp4", original.name);
    const item = { ...duplicate, name: original.name };
    writeFileSync(join(dir, "clip-2.mp4"), "unrelated");

    const results = await archive({ jobId, destDir, pulled: [item] });

    expect(results).toEqual([internal ? original : item]);
    expect(readdirSync(dir).sort()).toEqual(["clip-2.mp4", "clip.mp4", "clip.poster.jpg"]);
    expect(readFileSync(results[0].path, "utf8")).toBe(original.name);
    expect(
      readFileSync(join(destDir, internal ? "clip.poster.jpg" : "clip-1.poster.jpg"), "utf8"),
    ).toBe("poster:clip.mp4");
    const updated = readJob(jobId);
    ok(updated.updatedAt);
    expect(updated.updatedAt).not.toBe(submittedAt);
    expect(latest(updated).assets).toEqual([
      { ...original, outputPath: internal ? outputPath : item.path, pulledAt: updated.updatedAt },
    ]);
  },
);

it("shares a single archive across turns even when the title changes", async () => {
  using env = sandbox();
  const original = download(env.root, "sun.webp");
  const renamed = download(env.root, "moon.webp", original.name);
  const { jobId, dir } = setup([original], [renamed]);

  await archive({ jobId, destDir: env.root, pulled: [original, renamed] });

  expect(readdirSync(dir)).toEqual([original.name]);
  expect(readJob(jobId).turns.map((turn) => turn.assets?.map((asset) => asset.path))).toEqual([
    [join(dir, original.name)],
    [join(dir, original.name)],
  ]);
});

it("retains both downloads when a basename is reused for different bytes", async () => {
  using env = sandbox();
  const { jobId, dir } = setup([]);
  const first = download(env.root, "sun.webp", "first");
  await archive({ jobId, destDir: env.root, pulled: [first] });
  const second = download(env.root, "sun.webp", "second");

  await archive({ jobId, destDir: env.root, pulled: [second] });

  const paths = [join(dir, first.name), join(dir, "sun-1.webp")];
  expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(["first", "second"]);
  expect(latest(readJob(jobId)).assets).toMatchObject([
    { path: paths[0], sha256: first.sha256 },
    { path: paths[1], sha256: second.sha256 },
  ]);
});

it.each(["done", "failed", "quota_blocked"] as const)(
  "records only the first %s time",
  (status) => {
    using _env = sandbox();
    const job = readJob(setup([]).jobId);
    latest(job).status = status;
    timestampLatest(job, submittedAt);
    const later = "2020-01-02T00:00:00.000Z";

    timestampLatest(job, later);

    expect(job.updatedAt).toBe(later);
    expect(latest(job).finishedAt).toBe(submittedAt);
  },
);
