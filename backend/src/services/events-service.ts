import type { SupabaseClient } from '@supabase/supabase-js';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { eventDigest } from './events-tokens';

export const eventTimezone = 'America/Sao_Paulo';
const eventCalendar = new Intl.DateTimeFormat('en-CA', { timeZone: eventTimezone, year: 'numeric', month: '2-digit', day: '2-digit' });

export function eventLocalDate(value: string | null) {
  if (!value) return null;
  const parts = Object.fromEntries(eventCalendar.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return [parts.year, parts.month, parts.day].join('-');
}

type ProgramItem = { time: string; title: string };
export type EventRow = {
  id: string; slug: string; title: string; description: string | null; cover_url: string | null;
  starts_at: string | null; ends_at: string | null; venue_name: string | null; venue_address: string | null;
  program: ProgramItem[]; suitable_audience: string | null; capacity: number | null;
  registration_deadline: string | null; donation_amount: string | number | null; donation_unit: 'kg' | 'item' | null;
  status: 'draft' | 'published'; published_at: string | null; promo_code_hash?: string | null;
};
export type EventRegistrationRow = {
  id: string; event_id: string; full_name: string; email: string; phone: string; company: string; job_title: string;
  marketing_opt_in: boolean; source: string | null; medium: string | null; campaign: string | null;
  status: 'pending_email' | 'pending_review' | 'approved' | 'rejected'; created_at: string;
  verified_at: string | null; decided_at: string | null; ticket_id: string | null;
  verification_generation: number; verification_expires_at: string | null; approved_automatically?: boolean;
};
export type EventDonation = { amount: string; unit: 'kg' | 'item' };

const errors: Record<string, [number, string]> = {
  event_not_found: [404, 'Evento indisponível.'],
  slug_taken: [409, 'Este endereço já está em uso.'],
  promo_code_taken: [409, 'Este código já foi cadastrado neste evento.'],
  promo_code_not_found: [404, 'Código promocional indisponível.'],
  slug_locked: [409, 'O endereço fica fixo após a publicação.'],
  event_invalid: [422, 'Preencha os dados do evento e confira as datas.'],
  registration_closed: [409, 'As inscrições deste evento estão encerradas.'],
  sold_out: [409, 'Todas as vagas deste evento foram preenchidas.'],
  rate_limited: [429, 'Limite de solicitações atingido. Tente novamente mais tarde.'],
  verification_invalid: [422, 'Link de verificação inválido ou expirado.'],
  registration_not_found: [404, 'Inscrição indisponível.'],
  invalid_transition: [409, 'Esta inscrição não pode receber essa decisão.'],
  capacity_below_approved: [409, 'A capacidade precisa cobrir as vagas já aprovadas.'],
  donation_locked: [409, 'A doação foi comunicada aos participantes aprovados.'],
  donation_required: [422, 'Confirme o recebimento da doação para registrar a entrada.'],
  check_in_closed: [409, 'O check-in está fora do horário deste evento.'],
  resend_unavailable: [409, 'O reenvio está disponível para ingressos com falha ou entrega incerta.'],
  ticket_unavailable: [404, 'Ingresso indisponível para este evento.'],
  invalid_input: [422, 'Confira os dados informados.'],
  cover_too_large: [413, 'Envie uma imagem de até 8 MB.'],
  proxy_denied: [403, 'Formulário indisponível.'],
  unavailable: [503, 'Serviço temporariamente indisponível.'],
};

export class EventError extends Error {
  constructor(public readonly code: string, message?: string) {
    super(message ?? errors[code]?.[1] ?? 'Serviço temporariamente indisponível.');
  }
}

export function eventsErrorHandler(error: FastifyError | EventError, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof EventError) return reply.code(errors[error.code]?.[0] ?? 503).send({ error: error.message, code: error.code });
  if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ error: 'Confira os dados da solicitação.', code: 'invalid_input' });
  request.log.error({ code: error.code ?? 'database_error' }, 'Falha no módulo Eventos');
  return reply.code(503).send({ error: errors.unavailable[1], code: 'unavailable' });
}

export async function eventsRpc<T>(db: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) {
    if (error.code === 'P0001' && Object.hasOwn(errors, error.message)) throw new EventError(error.message);
    throw new Error('Events RPC failed', { cause: { code: error.code } });
  }
  return data as T;
}

export function eventUuid(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new EventError('invalid_input');
  return value.toLowerCase();
}

export function eventSlug(value: unknown, errorCode = 'event_not_found') {
  if (typeof value !== 'string' || value.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) throw new EventError(errorCode, errorCode === 'invalid_input' ? 'Use letras minúsculas, números e hífens no endereço.' : undefined);
  return value;
}

export function eventObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new EventError('invalid_input');
  return value as Record<string, unknown>;
}

export function eventText(value: unknown, max: number, label: string, required = true) {
  if (!required && (value === null || value === undefined || value === '')) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.trim().length > max ||
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) throw new EventError('invalid_input', 'Confira o campo ' + label + '.');
  return value.trim() || null;
}

function url(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed : null;
  } catch {
    return null;
  }
}

export function eventsPublicSite(value = process.env.EVENTS_PUBLIC_SITE_URL) {
  const parsed = url(value);
  if (parsed) return parsed.origin;
  if (process.env.NODE_ENV !== 'production' && value && /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/?$/.test(value)) return new URL(value).origin;
  return null;
}

function eventDate(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(Date.parse(value))) throw new EventError('invalid_input', 'Confira a data e o horário.');
  return new Date(value).toISOString();
}

export function eventDonation(row: Pick<EventRow, 'donation_amount' | 'donation_unit'>): EventDonation | null {
  return row.donation_amount != null && row.donation_unit ? { amount: String(row.donation_amount), unit: row.donation_unit } : null;
}

export function formatEventDonation(donation: EventDonation) {
  const number = Number(donation.amount);
  const unit = donation.unit === 'kg' ? 'kg' : number === 1 ? 'item' : 'itens';
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 }).format(number) + ' ' + unit;
}

function promoCodeHash(value: unknown, key: string) {
  const code = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-zA-Z0-9_-]{4,48}$/.test(code)) return null;
  if (!key) throw new EventError('unavailable');
  return eventDigest(key, 'event-promo:' + code.toUpperCase());
}

export function parseEventPromoCode(input: unknown, key: string) {
  const data = eventObject(input);
  const code = typeof data.code === 'string' ? data.code.trim() : '';
  const hash = promoCodeHash(code, key);
  if (!hash) throw new EventError('invalid_input', 'Use de 4 a 48 letras, números, hífens ou sublinhados no código promocional.');
  return { hash, hint: '•••' + code.slice(-3).toUpperCase(), label: eventText(data.label, 80, 'nome de referência', false) };
}

export function parseEventDraft(input: unknown, key = '') {
  const data = eventObject(input);
  const codeHash = promoCodeHash(data.promoCode, key);
  if (data.promoCode != null && !codeHash) {
    throw new EventError('invalid_input', 'Use de 4 a 48 letras, números, hífens ou sublinhados no código promocional.');
  }
  const capacity = data.capacity === '' || data.capacity == null ? null : data.capacity;
  if (capacity !== null && (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 1 || capacity > 100000)) {
    throw new EventError('invalid_input', 'Informe uma capacidade válida.');
  }
  const cover = data.coverUrl ? url(data.coverUrl) : null;
  if (data.coverUrl && !cover) throw new EventError('invalid_input', 'Informe uma URL HTTPS para a capa.');
  const program = data.program ?? [];
  if (!Array.isArray(program) || program.length > 60) throw new EventError('invalid_input', 'Confira a programação.');
  const entries = program.map(item => {
    const entry = eventObject(item);
    if (typeof entry.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(entry.time)) throw new EventError('invalid_input', 'Confira o horário da programação.');
    return { time: entry.time, title: eventText(entry.title, 200, 'título da atividade') };
  });
  const donation = data.donation == null ? null : eventObject(data.donation);
  let amount: number | null = null;
  if (donation) {
    const raw = typeof donation.amount === 'string' ? donation.amount.trim().replace(',', '.') : '';
    amount = Number(raw);
    if (!/^\d{1,5}(?:\.\d{1,3})?$/.test(raw) || amount <= 0 ||
      (donation.unit !== 'kg' && (donation.unit !== 'item' || !Number.isInteger(amount)))) {
      throw new EventError('invalid_input', 'Informe uma quantidade positiva de alimentos na unidade escolhida.');
    }
  }
  return {
    slug: eventSlug(data.slug, 'invalid_input'),
    title: eventText(data.title, 160, 'título'),
    description: eventText(data.description, 8000, 'descrição', false),
    cover_url: cover?.href ?? null,
    starts_at: eventDate(data.startsAt),
    ends_at: eventDate(data.endsAt),
    venue_name: eventText(data.venueName, 180, 'local', false),
    venue_address: eventText(data.venueAddress, 400, 'endereço', false),
    suitable_audience: eventText(data.suitableAudience, 800, 'público', false),
    program: entries,
    capacity,
    registration_deadline: eventDate(data.registrationDeadline),
    donation_amount: amount,
    donation_unit: donation?.unit ?? null,
    ...(data.promoCode !== undefined && { promo_code_hash: codeHash }),
  };
}

const nonCorporate = new Set([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.com.br', 'outlook.com', 'outlook.com.br', 'live.com', 'live.com.br', 'msn.com',
  'yahoo.com', 'yahoo.com.br', 'ymail.com', 'rocketmail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'uol.com.br', 'bol.com.br',
  'terra.com.br', 'ig.com.br', 'protonmail.com', 'proton.me', 'pm.me', 'gmx.com', 'gmx.net', 'mail.com', 'hey.com', 'fastmail.com',
  'mailinator.com', 'yopmail.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com', 'example.com', 'example.org', 'example.net',
  'tutanota.com', 'tuta.com', 'zohomail.com', 'zipmail.com.br', 'globo.com', 'r7.com', 'yandex.com', '163.com', 'qq.com',
]);

export function parseEventRegistration(input: unknown, key = '') {
  const data = eventObject(input);
  const email = eventText(data.email, 254, 'e-mail')?.toLowerCase() ?? '';
  const domain = email.split('@')[1] ?? '';
  const labels = domain.split('.');
  const personalDomain = labels.some((_, index) => nonCorporate.has(labels.slice(index).join('.')));
  if (!/^[a-z0-9!#$%&'*+\-/=?^_{|}~.]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(email) ||
    /^\./.test(email) || /\.@/.test(email) || email.includes('..') ||
    personalDomain) {
    throw new EventError('invalid_input', 'Informe um e-mail corporativo válido.');
  }
  const phone = eventText(data.phone, 35, 'telefone');
  if (!phone || !/^[+0-9 ()-]+$/.test(phone) || !/^\d{10,15}$/.test(phone.replace(/\D/g, ''))) {
    throw new EventError('invalid_input', 'Informe um telefone válido, com DDD.');
  }
  if (typeof data.marketingOptIn !== 'boolean') throw new EventError('invalid_input', 'Confira a preferência de contato.');
  const attribution = data.attribution == null ? {} : eventObject(data.attribution);
  const codeHash = promoCodeHash(data.promoCode, key);
  return {
    full_name: eventText(data.fullName, 160, 'nome'),
    email,
    phone,
    company: eventText(data.company, 160, 'empresa'),
    job_title: eventText(data.jobTitle, 160, 'cargo'),
    marketing_opt_in: data.marketingOptIn,
    marketing_consent_version: 'events-v1',
    source: eventText(attribution.source, 100, 'origem', false),
    medium: eventText(attribution.medium, 100, 'meio', false),
    campaign: eventText(attribution.campaign, 100, 'campanha', false),
    ...(codeHash && { promo_code_hash: codeHash }),
  };
}

export function eventDetails(row: EventRow) {
  return {
    slug: row.slug, title: row.title, description: row.description, coverUrl: row.cover_url,
    startsAt: row.starts_at, endsAt: row.ends_at, venueName: row.venue_name, venueAddress: row.venue_address,
    program: row.program, suitableAudience: row.suitable_audience, donation: eventDonation(row),
  };
}

export function publicEvent(row: EventRow, approved: number, now: string) {
  const registrationState = !row.registration_deadline || Date.parse(row.registration_deadline) <= Date.parse(now) ? 'closed'
    : row.capacity !== null && approved >= row.capacity ? 'sold_out' : 'open';
  return { ...eventDetails(row), registrationState };
}

export function adminEvent(row: EventRow, siteOrigin: string | null) {
  return {
    ...eventDetails(row), id: row.id, registrationDeadline: row.registration_deadline, capacity: row.capacity,
    status: row.status, publishedAt: row.published_at, promoCodeConfigured: Boolean(row.promo_code_hash),
    publicUrl: row.status === 'published' && siteOrigin ? siteOrigin + '/eventos/' + row.slug : null,
  };
}

export async function approvedCounts(db: SupabaseClient, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const { data, error } = await db.from('event_approved_counts').select('event_id,approved_count').in('event_id', ids);
  if (error) throw new Error('Could not load event availability');
  return new Map((data ?? []).map(row => [String(row.event_id), Number(row.approved_count)]));
}
