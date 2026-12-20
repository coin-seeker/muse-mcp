import { expect, it } from "bun:test";
import { USAGE_TTL_MS, usageExpired } from "../src/usage-ttl.ts";

const now = Date.parse("2026-12-18T00:00:00.000Z");
const at = (ageMs: number) => new Date(now - ageMs).toISOString();

it("keeps a fresh cache for logged-in and logged-out accounts", () => {
  const statuses = {
    main: { loggedIn: true, checkedAt: at(60_000) },
    sub: { loggedIn: false, checkedAt: at(60_000) },
  };
  const usage = { main: { checkedAt: at(60_000) } };
  expect(usageExpired(["main", "sub"], statuses, usage, now)).toBe(false);
});

it("refreshes when a logged-in account's usage is older than the TTL", () => {
  const statuses = { main: { loggedIn: true, checkedAt: at(60_000) } };
  const usage = { main: { checkedAt: at(USAGE_TTL_MS + 1) } };
  expect(usageExpired(["main"], statuses, usage, now)).toBe(true);
});

it("refreshes when a logged-in account has no usage or an account has no status", () => {
  expect(usageExpired(["main"], { main: { loggedIn: true, checkedAt: at(0) } }, {}, now)).toBe(
    true,
  );
  expect(usageExpired(["extra1"], {}, {}, now)).toBe(true);
});

it("ignores missing usage for logged-out accounts until their status expires", () => {
  const fresh = { sub: { loggedIn: false, checkedAt: at(60_000) } };
  const old = { sub: { loggedIn: false, checkedAt: at(USAGE_TTL_MS + 1) } };
  expect(usageExpired(["sub"], fresh, {}, now)).toBe(false);
  expect(usageExpired(["sub"], old, {}, now)).toBe(true);
});
