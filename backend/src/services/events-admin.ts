import type { SupabaseClient } from '@supabase/supabase-js';
import { EventError, type EventRegistrationRow } from './events-service';

type CheckInRow = { checked_in_at: string; donation_received: boolean };
type DeliveryRow = { kind: string; status: string; sent_at: string | null; generation: number; reminder_for_date: string | null };
type RegistrationRow = EventRegistrationRow & {
  event_check_ins: CheckInRow | CheckInRow[] | null;
  event_email_deliveries?: DeliveryRow[];
};
type Filters = {
  status?: string; query?: string; source?: string; marketingOptIn?: boolean;
};
type FilterQuery = Record<string, unknown>;
const statuses = new Set(['pending_email', 'pending_review', 'approved', 'rejected']);
const completeEmail = /^[^\s@]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

export function eventSearch(value: unknown) {
  if (typeof value !== 'string') return '';
  const text = value.trim().normalize('NFC').slice(0, 254);
  if (completeEmail.test(text)) return text.toLowerCase();
  return text.replace(/[^\p{L}\p{N} @.'’+-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

export function eventFilters(query: FilterQuery): Filters {
  const status = typeof query.status === 'string' && statuses.has(query.status) ? query.status : undefined;
  const source = typeof query.source === 'string' ? query.source.trim().slice(0, 100) || undefined : undefined;
  const marketingOptIn = query.marketingOptIn === 'true' ? true : query.marketingOptIn === 'false' ? false : undefined;
  return { status, query: eventSearch(query.query) || undefined, source, marketingOptIn };
}

function checkIn(row: Pick<RegistrationRow, 'event_check_ins'>) {
  return Array.isArray(row.event_check_ins) ? row.event_check_ins[0] : row.event_check_ins;
}

function registrationView(row: RegistrationRow, eventDate: string | null) {
  const arrival = checkIn(row);
  const deliveries = new Map<string, DeliveryRow>();
  for (const delivery of row.event_email_deliveries ?? []) {
    if (delivery.kind === 'reminder' && delivery.reminder_for_date !== eventDate) continue;
    if (delivery.generation > (deliveries.get(delivery.kind)?.generation ?? 0)) deliveries.set(delivery.kind, delivery);
  }
  return {
    id: row.id, fullName: row.full_name, email: row.email, phone: row.phone, company: row.company, jobTitle: row.job_title,
    marketingOptIn: row.marketing_opt_in, source: row.source, medium: row.medium, campaign: row.campaign,
    status: row.status, createdAt: row.created_at, verifiedAt: row.verified_at, decidedAt: row.decided_at,
    approvedAutomatically: row.approved_automatically === true,
    checkedInAt: arrival?.checked_in_at ?? null, donationReceived: arrival?.donation_received ?? false,
    emailDeliveries: [...deliveries.values()].map(delivery => ({ kind: delivery.kind, status: delivery.status, sentAt: delivery.sent_at })),
  };
}

function applySearch<T extends { eq: (field: string, value: string) => T; or: (filters: string) => T }>(query: T, value: string) {
  if (completeEmail.test(value)) return query.eq('email', value);
  // PostgREST maps '*' to the LIKE wildcard and accepts double quotes around filter values.
  return query.or('full_name.ilike."*' + value + '*",email.ilike."*' + value + '*"');
}

function registrationQuery(db: SupabaseClient, id: string, filters: Filters, withDeliveries: boolean, count?: 'exact') {
  const checks = 'event_check_ins(checked_in_at,donation_received)';
  const deliveries = 'event_email_deliveries(kind,status,sent_at,generation,reminder_for_date)';
  let query = db.from('event_registrations')
    .select('id,event_id,full_name,email,phone,company,job_title,marketing_opt_in,source,medium,campaign,status,created_at,verified_at,decided_at,approved_automatically,' +
      checks + (withDeliveries ? ',' + deliveries : ''), count ? { count } : undefined)
    .eq('event_id', id).order('created_at', { ascending: false }).order('id');
  if (filters.status) query = query.eq('status', filters.status);
  if (filters.source === '(direto)') query = query.is('source', null);
  else if (filters.source) query = query.eq('source', filters.source);
  if (filters.marketingOptIn !== undefined) query = query.eq('marketing_opt_in', filters.marketingOptIn);
  return filters.query ? applySearch(query, filters.query) : query;
}

export async function listEventRegistrations(db: SupabaseClient, id: string, eventDate: string | null, filters: Filters, page: number, pageSize: number) {
  const start = (page - 1) * pageSize;
  const { data, count, error } = await registrationQuery(db, id, filters, true, 'exact').range(start, start + pageSize - 1);
  if (error) throw new Error('Could not load event registrations');
  return { registrations: ((data ?? []) as unknown as RegistrationRow[]).map(row => registrationView(row, eventDate)), page, pageSize, total: count ?? 0 };
}

const channels = () => ({ requests: 0, approved: 0, present: 0 });

export async function eventSummary(db: SupabaseClient, id: string) {
  const summary = { ...channels(), donations: 0 };
  const bySource = new Map<string, ReturnType<typeof channels>>();
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from('event_registrations').select('source,status,event_check_ins(checked_in_at,donation_received)')
      .eq('event_id', id).order('id').range(offset, offset + 499);
    if (error) throw new Error('Could not load event summary');
    const rows = (data ?? []) as Pick<RegistrationRow, 'source' | 'status' | 'event_check_ins'>[];
    for (const row of rows) {
      const source = row.source ?? '(direto)';
      const totals = bySource.get(source) ?? channels();
      const arrival = checkIn(row);
      summary.requests++;
      totals.requests++;
      if (row.status === 'approved') {
        summary.approved++;
        totals.approved++;
      }
      if (arrival) {
        summary.present++;
        totals.present++;
        if (arrival.donation_received) summary.donations++;
      }
      bySource.set(source, totals);
    }
    if (rows.length < 500) break;
  }
  return { ...summary, bySource: [...bySource].map(([source, totals]) => ({ source, ...totals })).sort((a, b) => b.requests - a.requests) };
}

function cell(input: unknown) {
  let value = String(input ?? '').replace(/[\r\n]+/g, ' ');
  if (/^\s*[=+\-@\t]/.test(value)) value = "'" + value;
  return '"' + value.replace(/"/g, '""') + '"';
}

export async function* eventRegistrationCsv(db: SupabaseClient, id: string, filters: Filters) {
  const labels: Record<string, string> = { pending_email: 'Aguardando verificação', pending_review: 'Em análise', approved: 'Aprovada', rejected: 'Recusada' };
  let first = true;
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await registrationQuery(db, id, filters, false).range(offset, offset + 499);
    if (error) throw new Error('Could not export event registrations');
    const rows = (data ?? []) as unknown as RegistrationRow[];
    if (first) {
      yield '\uFEFFNome;E-mail;Telefone;Empresa;Cargo;Novidades;Origem;Meio;Campanha;Situação;Solicitada em;Verificada em;Decidida em;Entrada em;Doação recebida\r\n';
      first = false;
    }
    for (const row of rows) {
      const record = registrationView(row, null);
      yield [
        record.fullName, record.email, record.phone, record.company, record.jobTitle, record.marketingOptIn ? 'Sim' : 'Não',
        record.source, record.medium, record.campaign, labels[record.status], record.createdAt, record.verifiedAt, record.decidedAt,
        record.checkedInAt, record.donationReceived ? 'Sim' : 'Não',
      ].map(cell).join(';') + '\r\n';
    }
    if (rows.length < 500) break;
  }
}

export async function eventCheckInParticipants(db: SupabaseClient, id: string, lookup: { ticketId: string } | { query: string }) {
  const base = db.from('event_registrations').select('id,full_name,company,event_check_ins(checked_in_at,donation_received)')
    .eq('event_id', id).eq('status', 'approved');
  const query = 'ticketId' in lookup ? base.eq('ticket_id', lookup.ticketId) : applySearch(base, lookup.query);
  const { data, error } = await query.order('full_name').limit(12);
  if (error) throw new Error('Could not lookup event participants');
  if ('ticketId' in lookup && !data?.length) throw new EventError('ticket_unavailable');
  const rows = (data ?? []) as Pick<RegistrationRow, 'id' | 'full_name' | 'company' | 'event_check_ins'>[];
  return rows.map(row => {
    const arrival = checkIn(row);
    return { id: row.id, fullName: row.full_name, company: row.company, checkedInAt: arrival?.checked_in_at ?? null, donationReceived: arrival?.donation_received ?? false };
  });
}
