import { existsSync } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { basename, join, parse, resolve } from "node:path";
import type { Locator, Page } from "playwright";
import { type Media, probeMediaFile } from "./jobs.ts";
import { navigate } from "./muse-driver.ts";
import { hasCode } from "./queue.ts";
import { MuseError } from "./result.ts";

// Chat buttons describe generated images, whereas gallery buttons expose the bare title.
export function canonicalName(name: string) {
  return name
    .replace(/^생성된 (.+) 이미지$/, "$1")
    .replace(/^Generated image(?: of|:) (.+)$/i, "$1");
}
function buttons(page: Page) {
  return page.getByRole("log").getByRole("button", { name: / 열기$|^Open | Open$/i });
}
async function labels(items: Locator): Promise<Media[]> {
  return items.evaluateAll((nodes) =>
    nodes.map((node) => {
      const label = node.getAttribute("aria-label") ?? node.textContent ?? "";
      const name = label
        .replace(/^(?:Open|View) | (?:열기|보기|Open|View)$/gi, "")
        .replace(/(\.mp4) .+$/i, "$1")
        .trim();
      const video =
        /동영상|video|\.mp4/i.test(`${label} ${node.textContent}`) || !!node.querySelector("video");
      return { name, kind: video ? ("video" as const) : ("image" as const) };
    }),
  );
}
export async function logMedia(page: Page) {
  return (await labels(buttons(page))).map((m) => ({ ...m, name: canonicalName(m.name) }));
}
type Request = { readonly page: Page; readonly threadId?: string };
async function gallery({ page, threadId }: Request) {
  await navigate(page, threadId);
  const first = buttons(page).first();
  try {
    await first.waitFor({ state: "attached", timeout: 5000 });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return;
    throw error;
  }
  await first.click();
  const dialog = page.getByRole("dialog").last();
  const items = dialog
    .getByRole("navigation", { name: /미디어|media/i })
    .getByRole("button", { name: / 보기$|^View | View$/i });
  await items.first().waitFor();
  return { items, dialog, media: await labels(items) };
}
export async function listThreadMedia(input: Request & { readonly limit?: number }) {
  try {
    return (await gallery(input))?.media.slice(0, input.limit) ?? [];
  } finally {
    await dismissGallery(input.page);
  }
}
async function hidden(target: Locator, timeout: number) {
  try {
    await target.waitFor({ state: "hidden", timeout });
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return false;
    throw error;
  }
}
// The save menu stays open after a download; Escape closes it before the next item.
async function dismissMenu(page: Page) {
  const menu = page.getByRole("menu");
  if (!(await menu.count())) return;
  await page.keyboard.press("Escape");
  await hidden(menu.first(), 2000);
}
// The viewer needs one Escape per open layer (menu, preview, gallery).
async function dismissGallery(page: Page) {
  const dialog = page.getByRole("dialog").last();
  for (let i = 0; i < 4 && (await dialog.isVisible()); i++) {
    await page.keyboard.press("Escape");
    if (await hidden(dialog, 1000)) return;
  }
  if (await dialog.isVisible()) throw new MuseError("upstream_error", "Media viewer did not close");
}
export async function reserve(dir: string, filename: string, video: boolean) {
  const { name, ext } = parse(basename(filename));
  if (!name || name === "." || name === "..")
    throw new MuseError("invalid_media", "Unsafe filename");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (let i = 0; ; i++) {
    const stem = join(resolve(dir), i ? `${name}-${i}` : name);
    if (video && existsSync(`${stem}.poster.jpg`)) continue;
    const file = stem + ext;
    try {
      await (await open(file, "wx", 0o600)).close();
      return file;
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
  }
}
type Pull = Request & {
  readonly destDir: string;
  readonly mediaNames?: string[];
  readonly kind: "all" | Media["kind"];
  readonly latestOnly?: boolean;
};
export async function pullThreadMedia(input: Pull) {
  const { page, kind, mediaNames, destDir } = input;
  try {
    const view = await gallery(input);
    if (!view) throw new MuseError("not_found", "No thread media");
    const { dialog, items, media } = view;
    const names = mediaNames?.map(canonicalName);
    const remaining = names?.slice();
    const indices = media.map((_, index) => index);
    if (input.latestOnly) indices.reverse();
    const selected = indices.filter((index) => {
      const item = media[index];
      if (!item || (kind !== "all" && item.kind !== kind)) return false;
      if (!remaining) return true;
      if (!input.latestOnly) return remaining.includes(item.name);
      const position = remaining.indexOf(item.name);
      if (position < 0) return false;
      remaining.splice(position, 1);
      return true;
    });
    if (!selected.length || names?.some((name) => !media.some((m) => m.name === name)))
      throw new MuseError("not_found", "Requested media not found");
    const assets = [];
    for (const index of selected) {
      const item = media[index];
      if (!item) continue;
      await items.nth(index).click();
      await dialog.getByRole("button", { name: /^(추가 옵션|More options)$/i }).click();
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 60000 }),
        page.getByRole("menuitem", { name: /^(저장|Save)$/i }).click(),
      ]);
      await dismissMenu(page);
      const path = await reserve(destDir, download.suggestedFilename(), item.kind === "video");
      try {
        await download.saveAs(path);
        assets.push({ name: item.name, ...(await probeMediaFile(path, item.kind)) });
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      }
    }
    return assets;
  } finally {
    await dismissGallery(page);
  }
}
