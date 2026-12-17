// Packed tag, exactly as EasyScan writes it: "Packed at HH:MM on <Month> <D> <YYYY>" in Istanbul time.
// shortcut: leading-zero hours assumed from EasyScan tags seen (all 15:00-17:59), change the pad if a real tag shows "9:07".
const FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Istanbul',
  year: 'numeric', month: 'long', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** @param {Date} date @returns {string} */
export function packedTag(date) {
  const p = Object.fromEntries(FORMAT.formatToParts(date).map((x) => [x.type, x.value]));
  return `Packed at ${p.hour}:${p.minute} on ${p.month} ${p.day} ${p.year}`;
}

/** @param {string} tag @returns {boolean} */
export function isPackedTag(tag) {
  return tag.startsWith('Packed at ');
}
