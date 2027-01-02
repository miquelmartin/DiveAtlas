export const day = 86400000;
export const firstAnalysis = Date.UTC(1981, 8, 1);
export const isoDate = time => new Date(time).toISOString().slice(0, 10);
const label = new Intl.DateTimeFormat("en-GB", { month: "short", day: "numeric", timeZone: "UTC" });

// Use the local calendar date, then count whole days independent of DST.
export function weekCalendar(year) {
  const january = Date.UTC(year, 0, 1);
  const first = january - ((new Date(january).getUTCDay() + 6) % 7) * day;
  const index = date => Math.floor((date - first) / (7 * day)) + 1;
  return {
    current: today => index(Date.UTC(year, today.getMonth(), today.getDate())),
    count: index(Date.UTC(year, 11, 31)),
    range(number) {
      const start = new Date(first + (number - 1) * 7 * day);
      const end = new Date(+start + 6 * day);
      const from = start.getUTCMonth() === end.getUTCMonth() ? start.getUTCDate() : label.format(start);
      return { start, end, title: `${from}–${label.format(end)}` };
    },
  };
}
