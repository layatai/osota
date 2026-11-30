// Date helpers for the menu bar clock and the calendar. The clock pattern uses the same
// Unicode (LDML) letters as Itsycal: y M d D E a h H m w, with '…' for literal text.

export type CalendarSettings = { firstDay: number; showWeeks: boolean; showLocations: boolean; clockPattern: string };
export const defaultSettings: CalendarSettings = { firstDay: 0, showWeeks: false, showLocations: true, clockPattern: "EEE MMM d  h:mm a" };
const settingsKey = "osota.calendar";

export function loadSettings(): CalendarSettings {
  try {
    return { ...defaultSettings, ...JSON.parse(localStorage.getItem(settingsKey) ?? "{}") };
  } catch {
    return { ...defaultSettings };
  }
}
export function saveSettings(settings: CalendarSettings) {
  try { localStorage.setItem(settingsKey, JSON.stringify(settings)); } catch { /* private window: keep in memory */ }
  window.dispatchEvent(new CustomEvent("osota-calendar-settings"));
}

/** ISO 8601 week number, as Itsycal shows. */
export function isoWeek(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

const name = (date: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, options).format(date);
const pad = (n: number, width: number) => String(n).padStart(width, "0");

function field(letter: string, count: number, date: Date): string {
  const hours = date.getHours();
  switch (letter) {
    case "y": return count === 2 ? pad(date.getFullYear() % 100, 2) : String(date.getFullYear());
    case "M":
      if (count <= 2) return pad(date.getMonth() + 1, count);
      return name(date, { month: count === 3 ? "short" : count === 4 ? "long" : "narrow" });
    case "d": return pad(date.getDate(), count);
    case "D": {
      // Whole days from Jan 1 (midnight to midnight; Math.round absorbs DST hours).
      const start = new Date(date.getFullYear(), 0, 1);
      const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      return pad(Math.round((day.getTime() - start.getTime()) / 86_400_000) + 1, count);
    }
    case "E": return name(date, { weekday: count <= 3 ? "short" : count === 4 ? "long" : "narrow" });
    case "a": return hours < 12 ? "AM" : "PM";
    case "h": return pad(hours % 12 || 12, count);
    case "H": return pad(hours, count);
    case "m": return pad(date.getMinutes(), count);
    case "w": return pad(isoWeek(date), count);
    default: return letter.repeat(count);
  }
}

export function formatPattern(pattern: string, date: Date): string {
  let out = "";
  for (let i = 0; i < pattern.length;) {
    const ch = pattern[i]!;
    if (ch === "'") {
      // '' is a literal quote; '…' is literal text.
      if (pattern[i + 1] === "'") { out += "'"; i += 2; continue; }
      for (i++; i < pattern.length; i++) {
        if (pattern[i] !== "'") out += pattern[i];
        else if (pattern[i + 1] === "'") { out += "'"; i++; }
        else { i++; break; }
      }
      continue;
    }
    if (/[A-Za-z]/u.test(ch)) {
      let count = 1;
      while (pattern[i + count] === ch) count++;
      out += field(ch, count, date);
      i += count;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
export function parseDay(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}
export function addDays(date: Date, days: number) { return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days); }
export function addMonths(date: Date, months: number) {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), last));
}
/** The 6 × 7 days shown for the month containing `date`. */
export function monthGrid(date: Date, firstDay: number): Date[] {
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const start = addDays(first, -((first.getDay() - firstDay + 7) % 7));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}
