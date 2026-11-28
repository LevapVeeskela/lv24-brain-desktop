export function formatDateTime(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString(locale, {
    dateStyle: "short",
    timeStyle: "medium",
  });
}

/**
 * "5 minutes ago" / "in 2 days" in the given locale. `—` for a missing value,
 * the raw value when it does not parse. `now` is injectable for tests.
 */
export function formatRelativeTime(
  value: string | undefined,
  locale: string,
  now: number = Date.now(),
): string {
  if (!value) {
    return "—";
  }
  const time = Date.parse(value);
  if (Number.isNaN(time)) {
    return value;
  }
  const seconds = Math.round((time - now) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const absolute = Math.abs(seconds);
  if (absolute < 60) {
    return format.format(seconds, "second");
  }
  if (absolute < 3600) {
    return format.format(Math.round(seconds / 60), "minute");
  }
  if (absolute < 86400) {
    return format.format(Math.round(seconds / 3600), "hour");
  }
  return format.format(Math.round(seconds / 86400), "day");
}
