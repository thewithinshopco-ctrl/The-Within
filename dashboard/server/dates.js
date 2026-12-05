const DAY_MS = 86_400_000;
const periods = new Set(["last_7", "last_30", "last_90", "month_to_date", "year_to_date"]);

function isoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function dateSelection(query) {
  if (query.from !== undefined || query.to !== undefined) {
    if (!isoDate(query.from) || !isoDate(query.to) || query.from > query.to) {
      throw new RangeError("Choose a valid start date and end date in order.");
    }
    return { period: "custom", from: query.from, to: query.to };
  }

  const period = query.period ?? "last_30";
  if (!periods.has(period)) throw new RangeError("Choose a date range from the date filter.");
  return { period };
}

export function reportingRange(selection, timezone, now = new Date()) {
  const dateFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  const parts = Object.fromEntries(dateFormat.formatToParts(now).map(({ type, value }) => [type, value]));
  const today = [parts.year, parts.month, parts.day].join("-");
  const to = selection.to ?? today;
  if (to > today) throw new RangeError("The end date must be on or before today in the store’s time zone.");

  let from = selection.from;
  if (selection.period === "month_to_date") from = today.slice(0, 7) + "-01";
  if (selection.period === "year_to_date") from = today.slice(0, 4) + "-01-01";
  if (!from) {
    const days = Number(selection.period.slice(5));
    from = new Date(Date.parse(today) - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  }

  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  let grain = "day";
  if (days > 90) grain = "week";
  if (days > 365) grain = "month";
  if (days > 3_650) grain = "quarter";
  if (days > 10_950) grain = "year";
  if (days > 365_000) throw new RangeError("Choose a range shorter than 1,000 years.");
  return { from, to, today, grain, period: selection.period };
}
