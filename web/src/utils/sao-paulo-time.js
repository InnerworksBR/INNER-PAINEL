export const SAO_PAULO = 'America/Sao_Paulo';

const displayDate = new Intl.DateTimeFormat('pt-BR', {
  timeZone: SAO_PAULO, dateStyle: 'short', timeStyle: 'short',
});
const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: SAO_PAULO, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function formatSaoPauloDate(timestamp) {
  return timestamp ? displayDate.format(new Date(timestamp)) : '—';
}

export function saoPauloWallTime(timestamp) {
  const parts = Object.fromEntries(localDate.formatToParts(new Date(timestamp)).map(({ type, value }) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute;
}

export function toSaoPauloTimestamp(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const wallTimeAsUtc = Date.parse(value + 'Z');
  if (!Number.isFinite(wallTimeAsUtc)) return null;
  const wallTimeAtCandidate = Date.parse(saoPauloWallTime(wallTimeAsUtc) + 'Z');
  const timestamp = wallTimeAsUtc + (wallTimeAsUtc - wallTimeAtCandidate);
  return saoPauloWallTime(timestamp) === value ? new Date(timestamp).toISOString() : null;
}
