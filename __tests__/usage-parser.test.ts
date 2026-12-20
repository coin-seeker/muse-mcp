import { expect, it } from "bun:test";
import { parseUsageDialogText } from "../src/usage.ts";

const dialog = {
  now: new Date(2026, 11, 18, 12),
  tierLabel: "무료 요금제",
  weeklyPct: 29,
  extraLabel: "추가 토큰",
  extraPct: 0,
};

it("parses Korean settings and excludes email lines from cached text", () => {
  const lines = ["12월 23일에 주간 한도가 재설정됩니다", "29%", "토큰 310억개 남음"];
  const usage = parseUsageDialogText({
    ...dialog,
    text: [...lines, "토큰 user@example.org"].join("\n"),
  });
  expect(usage).toEqual({
    tierName: "무료 요금제",
    weeklyPct: 29,
    weeklyResetsAt: "2026-12-23",
    extraTokensPct: 0,
    extraTokensRemaining: 31000000000,
    rawText: lines,
  });
});

it.each([
  ["2.5만", 25000],
  ["1.2억", 120000000],
  ["3조", 3000000000000],
] as const)("expands %s tokens", (amount, expected) => {
  const usage = parseUsageDialogText({ ...dialog, text: `토큰 ${amount}개 남음` });
  expect(usage.extraTokensRemaining).toBe(expected);
});

it.each([
  ["1월 2일", "2027-01-02"],
  ["12월 17일", "2027-12-17"],
  ["12월 18일", "2026-12-18"],
])("rolls over only past reset dates: %s", (date, expected) => {
  const usage = parseUsageDialogText({ ...dialog, text: `${date}에 주간 한도가 재설정됩니다` });
  expect(usage.weeklyResetsAt).toBe(expected);
});

it("parses English reset and fractional billion tokens", () => {
  const usage = parseUsageDialogText({
    ...dialog,
    tierLabel: "Free",
    extraLabel: "Additional tokens",
    text: "resets on Dec 23\n12.5B tokens left",
  });
  expect(usage.weeklyResetsAt).toBe("2026-12-23");
  expect(usage.extraTokensRemaining).toBe(12500000000);
});

it("returns null rather than zero or an invented date for unknown text", () => {
  const usage = parseUsageDialogText({ ...dialog, text: "unavailable" });
  expect(usage.weeklyResetsAt).toBeNull();
  expect(usage.extraTokensRemaining).toBeNull();
});
