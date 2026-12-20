import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, createReadStream, mkdirSync } from "node:fs";
import { chmod, copyFile, open, stat } from "node:fs/promises";
import { basename, join, parse, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { accountName, atomicWrite, readJson } from "./accounts.ts";
import { loadConfig } from "./config.ts";
import { MuseError } from "./result.ts";

export const outputKind = z.enum(["image", "video", "both"]);
export const threadId = z.union([z.literal("main"), z.uuid()]);
export const media = z.object({ name: z.string(), kind: z.enum(["image", "video"]) });
export type Media = z.output<typeof media>;
export const pulledAsset = media.extend({
  path: z.string(),
  outputPath: z.string().nullable().optional(),
  posterPath: z.string().nullable().optional(),
  byteLen: z.number().int().nonnegative(),
  sha256: z.string(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  codec: z.string().nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  pulledAt: z.iso.datetime(),
});
export type PulledAsset = z.output<typeof pulledAsset>;
const status = z.enum([
  "generating_image",
  "image_ready",
  "generating_video",
  "done",
  "awaiting_input",
  "quota_blocked",
  "failed",
]);
const turn = z.object({
  adopted: z.boolean().optional(),
  prompt: z.string(),
  outputKind,
  referenceFiles: z.array(z.string()),
  submittedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  assets: z.array(pulledAsset).optional(),
  baselineMedia: z.array(media),
  status,
  media: z.array(media),
  error: z.string().optional(),
  lastMessage: z.string().optional(),
});
export const manifest = z.object({
  source: z.enum(["mcp", "external"]).default("mcp"),
  jobId: z.uuid(),
  createdAt: z.iso.datetime().optional(),
  updatedAt: z.iso.datetime().optional(),
  name: z.string(),
  account: accountName,
  threadId,
  turns: z.array(turn).min(1),
});
export type Job = z.output<typeof manifest>;
export type Turn = z.output<typeof turn>;
export function timestampLatest(job: Job, at = new Date().toISOString()) {
  job.updatedAt = at;
  const turn = latest(job);
  if (["done", "failed", "quota_blocked"].includes(turn.status)) turn.finishedAt ??= at;
  return job;
}
export function jobDir(jobId: string) {
  return join(loadConfig().mediaDir, "runs", z.uuid().parse(jobId));
}
export function readJob(jobId: string) {
  const data = readJson(join(jobDir(jobId), "manifest.json"));
  if (!data) throw new MuseError("not_found", "Unknown job");
  return manifest.parse(data);
}
export function saveJob(job: z.input<typeof manifest>) {
  atomicWrite(join(jobDir(job.jobId), "manifest.json"), manifest.parse(job));
}
export function latest(job: Job) {
  const current = job.turns.at(-1);
  if (!current) throw new MuseError("invalid_job", "Missing turn");
  return current;
}
export function diffMedia(current: readonly Media[], baseline: readonly Media[]) {
  const counts = new Map<string, number>();
  const key = (m: Media) => `${m.kind}:${m.name}`;
  for (const item of baseline) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return current.filter((item) => {
    const remaining = counts.get(key(item)) ?? 0;
    if (!remaining) return true;
    counts.set(key(item), remaining - 1);
    return false;
  });
}
const MAX_MUSE_REFERENCE_BYTES = 20 * 1024 * 1024;
function isSupportedImageHead(head: Uint8Array, len: number): boolean {
  const signature = Buffer.from(head.subarray(0, len)).toString("latin1");
  return (
    signature.startsWith("\x89PNG\r\n\x1a\n") ||
    signature.startsWith("\xff\xd8\xff") ||
    (signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP") ||
    signature.startsWith("GIF87a") ||
    signature.startsWith("GIF89a")
  );
}
async function validateReferenceFile(file: string) {
  try {
    const handle = await open(resolve(file), constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size === 0 || info.size > MAX_MUSE_REFERENCE_BYTES)
        throw new MuseError("invalid_argument", "Expected a non-empty regular file up to 20 MiB");
      const head = Buffer.alloc(12);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      if (!isSupportedImageHead(head, bytesRead))
        throw new MuseError("invalid_argument", "Expected a PNG, JPEG, WebP or GIF reference");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof MuseError) throw error;
    throw new MuseError("invalid_argument", "Cannot read reference file");
  }
}
export async function copyReferences(jobId: string, files: readonly string[]) {
  const dir = jobDir(jobId);
  await Promise.all(files.map(validateReferenceFile));
  for (const child of ["refs", "assets"])
    mkdirSync(join(dir, child), { recursive: true, mode: 0o700 });
  return Promise.all(
    files.map(async (file) => {
      const folder = join(dir, "refs", randomUUID());
      mkdirSync(folder, { mode: 0o700 });
      const dest = join(folder, basename(file));
      await copyFile(file, dest);
      await chmod(dest, 0o600);
      return dest;
    }),
  );
}
const run = promisify(execFile);
const probe = z.object({
  streams: z.array(
    z.object({
      codec_type: z.string(),
      codec_name: z.string().optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
    }),
  ),
  format: z.object({ duration: z.coerce.number().positive().optional() }),
});
async function poster(file: string) {
  const { dir, name } = parse(file);
  const dest = join(dir, `${name}.poster.jpg`);
  for (const seek of ["0.5", "0"]) {
    await run(
      "ffmpeg",
      ["-v", "error", "-y", "-ss", seek, "-i", file, "-frames:v", "1", "-q:v", "2", dest],
      { timeout: 30000 },
    );
    if (
      await stat(dest).then(
        (s) => s.size > 0,
        (error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
          throw error;
        },
      )
    )
      return dest;
  }
  throw new MuseError("invalid_media", "Poster extraction failed");
}
export async function probeMediaFile(filePath: string, kind: Media["kind"]) {
  const path = resolve(filePath);
  const byteLen = (await stat(path)).size;
  if (!byteLen) throw new MuseError("invalid_media", "Empty file");
  const { stdout } = await run(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
    { timeout: 30000 },
  );
  const result = probe.parse(JSON.parse(stdout));
  const stream = result.streams.find((s) => s.codec_type === "video");
  if (
    !stream?.width ||
    !stream.height ||
    !stream.codec_name ||
    (kind === "video" && !result.format.duration)
  )
    throw new MuseError("invalid_media", "Invalid visual stream");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return {
    path,
    kind,
    byteLen,
    sha256: hash.digest("hex"),
    width: stream.width,
    height: stream.height,
    codec: stream.codec_name,
    durationMs: result.format.duration ? Math.round(result.format.duration * 1000) : null,
    posterPath: kind === "video" ? await poster(path) : undefined,
  };
}
