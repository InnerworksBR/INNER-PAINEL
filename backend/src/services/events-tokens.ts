import { createHmac, timingSafeEqual } from 'node:crypto';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Purpose = 'verify' | 'view' | 'check-in';

export function eventDigest(secret: string, value: string) {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export function sameEventSecret(expected: string, actual: unknown) {
  if (!expected || typeof actual !== 'string') return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createEventToken(key: string, purpose: Purpose, eventId: string, subjectId: string, generation = 0, expiry?: Date) {
  const payload = [purpose, eventId, subjectId, generation, expiry ? Math.floor(expiry.getTime() / 1000) : 0].join('.');
  return payload + '.' + eventDigest(key, payload);
}

export function readEventToken(key: string, purpose: Purpose, input: unknown, now = new Date()) {
  if (!key || typeof input !== 'string' || input.length > 235) return null;
  const parts = input.split('.');
  if (parts.length !== 6) return null;
  const [kind, eventId, subjectId, generationValue, expiryValue, signature] = parts;
  if (kind !== purpose || !uuid.test(eventId) || !uuid.test(subjectId) ||
    !/^\d{1,10}$/.test(generationValue) || !/^\d{1,12}$/.test(expiryValue) ||
    !sameEventSecret(eventDigest(key, parts.slice(0, -1).join('.')), signature)) return null;
  const generation = Number(generationValue);
  const expiry = Number(expiryValue);
  if (purpose === 'verify' ? generation < 1 || expiry * 1000 <= now.getTime() : generation !== 0 || expiry !== 0) {
    return null;
  }
  return { eventId, subjectId, generation };
}
