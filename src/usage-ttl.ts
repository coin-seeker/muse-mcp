export const USAGE_TTL_MS = 300_000;

type Checked = { readonly checkedAt: string };
type Status = Checked & { readonly loggedIn: boolean };

export function olderThanTtl(entry: Checked | undefined, now: number) {
  return !entry || now - Date.parse(entry.checkedAt) > USAGE_TTL_MS;
}

export function usageExpired(
  names: readonly string[],
  statuses: Readonly<Record<string, Status | undefined>>,
  usage: Readonly<Record<string, Checked | undefined>>,
  now: number,
) {
  return names.some((name) => {
    const status = statuses[name];
    if (olderThanTtl(status, now)) return true;
    return !!status?.loggedIn && olderThanTtl(usage[name], now);
  });
}
