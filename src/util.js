/** Shared small utilities. */

/** Escape a string for Telegram HTML. */
export function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Current time as an ISO string. */
export function nowIso() {
  return new Date().toISOString();
}

/** Human date for prompts, in the agency timezone. */
export function todayStr(tz) {
  return new Intl.DateTimeFormat('en-ZA', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: tz || 'Africa/Johannesburg',
  }).format(new Date());
}
