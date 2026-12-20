import { constants } from "node:fs";
import { chmod, copyFile, lstat, rm } from "node:fs/promises";
import { basename, dirname, join, parse, resolve } from "node:path";
import { jobDir, latest, readJob, saveJob, type Job, type PulledAsset } from "./jobs.ts";
import { canonicalName, reserve, type pullThreadMedia } from "./media.ts";
import { hasCode } from "./queue.ts";
import { MuseError } from "./result.ts";

type Download = Awaited<ReturnType<typeof pullThreadMedia>>[number];

async function findArchive(job: Job, dir: string, sha256: string) {
  for (const turn of job.turns) {
    for (const asset of turn.assets ?? []) {
      if (asset.sha256 !== sha256 || dirname(resolve(asset.path)) !== dir) continue;
      try {
        if ((await lstat(asset.path)).isFile()) return asset;
      } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
      }
    }
  }
}

function posterFor(path: string) {
  const { dir, name } = parse(path);
  return join(dir, `${name}.poster.jpg`);
}

async function copyArchive(dir: string, item: Download) {
  const path = await reserve(dir, basename(item.path), item.kind === "video");
  let posterPath: string | null = null;
  try {
    await copyFile(item.path, path);
    await chmod(path, 0o600);
    if (item.kind === "video" && item.posterPath) {
      await copyFile(item.posterPath, posterFor(path), constants.COPYFILE_EXCL);
      posterPath = posterFor(path);
      await chmod(posterPath, 0o600);
    }
    return { path, posterPath };
  } catch (error) {
    await rm(path, { force: true });
    if (posterPath) await rm(posterPath, { force: true });
    throw error;
  }
}

async function archiveInternal(dir: string, item: Download, existing?: PulledAsset) {
  const path = resolve(item.path);
  const posterPath = item.posterPath ? resolve(item.posterPath) : null;
  if (dirname(path) !== dir || (posterPath && posterPath !== posterFor(path)))
    throw new MuseError("invalid_media", "Unexpected download path");
  if (existing) {
    if (path !== resolve(existing.path)) {
      await rm(path);
      if (posterPath && posterPath !== existing.posterPath) await rm(posterPath);
    }
    return { path: existing.path, posterPath: existing.posterPath };
  }
  await chmod(path, 0o600);
  if (posterPath) await chmod(posterPath, 0o600);
  return { path, posterPath };
}

export async function archiveAndRecordPulledAssets(input: {
  readonly jobId: string;
  readonly destDir: string;
  readonly pulled: readonly Download[];
}) {
  const dir = resolve(jobDir(input.jobId), "assets");
  const internal = resolve(input.destDir) === dir;
  const job = readJob(input.jobId);
  const pulledAt = new Date().toISOString();
  const results: Download[] = [];
  for (const item of input.pulled) {
    const name = canonicalName(item.name);
    const target =
      job.turns.findLast((turn) =>
        turn.media.some((m) => m.kind === item.kind && canonicalName(m.name) === name),
      ) ?? latest(job);
    const existing = await findArchive(job, dir, item.sha256);
    const { path, posterPath } = internal
      ? await archiveInternal(dir, item, existing)
      : (existing ?? (await copyArchive(dir, item)));
    const outputPath = internal ? (existing?.outputPath ?? null) : resolve(item.path);
    const record = { ...item, path, posterPath, outputPath, pulledAt };
    const assets = (target.assets ??= []);
    const index = assets.findIndex((asset) => asset.sha256 === item.sha256);
    if (index < 0) assets.push(record);
    else assets[index] = record;
    results.push(internal ? { ...item, path, posterPath: posterPath ?? undefined } : item);
  }
  job.updatedAt = pulledAt;
  saveJob(job);
  return results;
}
