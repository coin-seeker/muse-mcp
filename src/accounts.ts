import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { loadConfig } from "./config.ts";
import { hasCode, withLock } from "./queue.ts";
import { MuseError } from "./result.ts";

export const ACCOUNT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const accountName = z.string().regex(ACCOUNT_NAME);
const entry = z.object({
  profile: z.string().refine(isAbsolute),
  port: z.number().int().min(9402).max(65535),
});
const registry = z.object({ v: z.literal(1), accounts: z.record(accountName, entry) });
export function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}
export function atomicWrite(file: string, data: unknown) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(tmp, JSON.stringify(data) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
function dynamic() {
  const raw = readJson(join(loadConfig().stateDir, "accounts.json"));
  return registry.parse(raw === undefined ? { v: 1, accounts: {} } : raw).accounts;
}
export function listAccounts() {
  return ["main", "sub", ...Object.keys(dynamic()).sort()];
}
export function isRemovableAccount(name: string): boolean {
  return name !== "main" && name !== "sub";
}
export function resolveAccount(name = "main") {
  if (!listAccounts().includes(name))
    throw new MuseError("invalid_argument", `Unknown account: ${name}`);
  return name;
}
export function accountConfig(name: string) {
  const c = loadConfig();
  if (name === "main") return { profile: c.profileDir, port: c.cdpPort };
  if (name === "sub") return { profile: c.subProfileDir, port: c.subCdpPort };
  return entry.parse(dynamic()[resolveAccount(name)]);
}
export function accountDir(name: string) {
  return join(loadConfig().stateDir, "state", accountName.parse(name));
}
export function registerAccount(name: string) {
  if (!accountName.safeParse(name).success)
    throw new MuseError("invalid_argument", "Invalid account name");
  if (listAccounts().includes(name)) return { account: name, registered: false };
  const c = loadConfig();
  const accounts = dynamic();
  const used = new Set([c.cdpPort, c.subCdpPort, ...Object.values(accounts).map((a) => a.port)]);
  let port = 9402;
  while (port <= 65535) {
    if (!used.has(port)) {
      const probe = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
      if (probe.error) throw probe.error;
      if (probe.status === 1) break;
    }
    port++;
  }
  accounts[name] = entry.parse({ profile: join(c.stateDir, `chrome-profile-${name}`), port });
  mkdirSync(c.stateDir, { recursive: true, mode: 0o700 });
  chmodSync(c.stateDir, 0o700);
  atomicWrite(join(c.stateDir, "accounts.json"), { v: 1, accounts });
  return { account: name, registered: true };
}

export function unregisterAccount(name: string) {
  if (!accountName.safeParse(name).success)
    throw new MuseError("invalid_argument", "Invalid account name");
  if (!isRemovableAccount(name))
    throw new MuseError("invalid_argument", "Built-in accounts cannot be removed");
  const accounts = dynamic();
  if (!Object.hasOwn(accounts, name))
    throw new MuseError("invalid_argument", `Unknown account: ${name}`);
  const { profile } = entry.parse(accounts[name]);
  delete accounts[name];
  atomicWrite(join(loadConfig().stateDir, "accounts.json"), { v: 1, accounts });
  return { account: name, profile };
}

// Registry and shared cache read/modify/write cycles must also serialize across stdio clients.
export function sharedUpdate<T>(update: () => T) {
  return withLock(join(loadConfig().stateDir, "shared"), async () => update());
}
export function accountCache<T extends z.ZodType>(filename: string, schema: T) {
  const file = () => join(loadConfig().stateDir, filename);
  const data = z.object({ v: z.literal(1), accounts: z.record(accountName, schema) });
  function read() {
    return data.parse(readJson(file()) ?? { v: 1, accounts: {} }).accounts;
  }
  function save(name: string, value: z.output<T>) {
    return sharedUpdate(() =>
      atomicWrite(file(), {
        v: 1,
        updatedAt: new Date().toISOString(),
        accounts: { ...read(), [name]: value },
      }),
    );
  }
  // Only callers already holding the shared lock may drop directly.
  function drop(name: string) {
    const current = read();
    if (!Object.hasOwn(current, name)) return;
    const { [name]: _dropped, ...rest } = current;
    atomicWrite(file(), { v: 1, updatedAt: new Date().toISOString(), accounts: rest });
  }
  function remove(name: string) {
    return sharedUpdate(() => drop(name));
  }
  return { read, save, drop, remove };
}
