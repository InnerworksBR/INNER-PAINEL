import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildEventEmail, classifyEventSmtpError, configuredEventMailer, type EventEmailKind } from '../services/events-mail';
import { eventLocalDate, eventsPublicSite, eventsRpc, type EventRegistrationRow, type EventRow } from '../services/events-service';
import { eventQrPng } from '../services/events-ticket';
import { createEventToken } from '../services/events-tokens';

type Delivery = {
  id: string; event_id: string; registration_id: string; kind: EventEmailKind; generation: number; attempts: number;
  reminder_for_date: string | null;
};
type Mail = ReturnType<typeof buildEventEmail> & {
  from: string; to: string; messageId: string;
  attachments?: { filename: string; content: Buffer; contentType: string; cid: string }[];
};
type Mailer = { from: string; transport: { sendMail: (message: Mail) => Promise<{ accepted?: unknown[] }> } };
type Options = { now?: () => Date; mailer?: Mailer; siteOrigin?: string; tokenKey?: string };
type DeliveryStatus = 'sent' | 'pending' | 'failed' | 'uncertain' | 'cancelled';

function eventLink(delivery: Delivery, event: EventRow, registration: EventRegistrationRow, site: string, key: string, now: Date) {
  if (event.status !== 'published' || !event.ends_at || Date.parse(event.ends_at) <= now.getTime()) return null;
  const url = site + '/eventos/' + event.slug;
  if (delivery.kind === 'verification') {
    if (!event.starts_at || Date.parse(event.starts_at) <= now.getTime() ||
      registration.status !== 'pending_email' || registration.verification_generation !== delivery.generation ||
      !registration.verification_expires_at || Date.parse(registration.verification_expires_at) <= now.getTime()) return null;
    const token = createEventToken(key, 'verify', event.id, registration.id, delivery.generation, new Date(registration.verification_expires_at));
    return url + '/verificar-email#token=' + token;
  }
  if (registration.status !== 'approved' || !registration.ticket_id) return null;
  return url + '/ingresso#token=' + createEventToken(key, 'view', event.id, registration.ticket_id);
}

export async function runEventEmailDeliveries(db: SupabaseClient, options: Options = {}) {
  const mailer = options.mailer ?? configuredEventMailer();
  const site = eventsPublicSite(options.siteOrigin);
  const key = options.tokenKey ?? process.env.EVENTS_TOKEN_SECRET;
  if (!mailer || !site || !key) return;
  const clock = options.now ?? (() => new Date());
  await eventsRpc(db, 'events_enqueue_reminders', { p_now: clock().toISOString() });

  // A bounded batch gives each process a chance to yield. Each item is claimed just before sending.
  for (let index = 0; index < 40; index++) {
    const token = randomUUID();
    const delivery = await eventsRpc<Delivery | null>(db, 'events_claim_delivery', { p_token: token, p_now: clock().toISOString() });
    if (!delivery) break;
    const [eventResult, registrationResult] = await Promise.all([
      db.from('events').select('*').eq('id', delivery.event_id).maybeSingle(),
      db.from('event_registrations').select('*').eq('id', delivery.registration_id).eq('event_id', delivery.event_id).maybeSingle(),
    ]);
    let status: DeliveryStatus;
    let error: string | null = null;
    let next: string | null = null;
    if (eventResult.error || registrationResult.error) {
      status = delivery.attempts >= 6 ? 'failed' : 'pending';
      error = 'database_read_failed';
    } else if (!eventResult.data || !registrationResult.data) {
      status = 'cancelled';
    } else {
      const event = eventResult.data as EventRow;
      const registration = registrationResult.data as EventRegistrationRow;
      const link = eventLink(delivery, event, registration, site, key, clock());
      if (delivery.kind === 'reminder' && delivery.reminder_for_date !== eventLocalDate(event.starts_at)) {
        status = 'cancelled';
        error = 'reminder_rescheduled';
      } else if (!link) status = 'cancelled';
      else {
        const message = buildEventEmail(delivery.kind, event, registration.full_name, link);
        const qr = delivery.kind !== 'verification' && registration.ticket_id ? await eventQrPng(key, event.id, registration.ticket_id) : null;
        try {
          const result = await mailer.transport.sendMail({
            ...message, from: mailer.from, to: registration.email, messageId: '<event-' + delivery.id + '@' + new URL(site).hostname + '>',
            ...(qr ? { attachments: [{ filename: 'ingresso-qr.png', content: qr, contentType: 'image/png', cid: 'event-ticket' }] } : {}),
          });
          status = result.accepted?.length ? 'sent' : 'failed';
          if (status === 'failed') error = 'smtp_recipient_not_accepted';
        } catch (failure) {
          status = classifyEventSmtpError(failure, delivery.attempts);
          const smtpCode = Number((failure as { responseCode?: unknown } | null)?.responseCode);
          error = status === 'uncertain' ? 'smtp_uncertain' : 'smtp_' + smtpCode;
        }
      }
    }
    if (status === 'pending') next = new Date(clock().getTime() + Math.min(120, 5 * 2 ** delivery.attempts) * 60_000).toISOString();
    await eventsRpc(db, 'events_finish_delivery', {
      p_id: delivery.id, p_token: token, p_status: status, p_error: error, p_next_attempt_at: next, p_now: clock().toISOString(),
    });
  }
}
