// Pure formatting for the History page.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ist = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Istanbul', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** "17 Dec, 14:05" in Istanbul time. */
export function fmtTime(iso) {
  const p = Object.fromEntries(ist.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${Number(p.day)} ${MONTHS[p.month - 1]}, ${p.hour}:${p.minute}`;
}

export const historyUrl = (q) => `/api/history?limit=100${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`;
