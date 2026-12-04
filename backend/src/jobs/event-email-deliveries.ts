import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildEventEmail, classifyEventSmtpError, configuredEventMailer, eventsMicrosoftMail, type EventEmailKind } from '../services/events-mail';
import { eventLocalDate, eventsPublicSite, eventsRpc, type EventRegistrationRow, type EventRow } from '../services/events-service';
import { eventQrPng } from '../services/events-ticket';
import { createEventToken } from '../services/events-tokens';
import { marketingTransport } from '../services/site-marketing-microsoft';

type Delivery = {
  id: string; event_id: string; registration_id: string; kind: EventEmailKind; generation: number; attempts: number;
  reminder_for_date: string | null;
};
type Mail = ReturnType<typeof buildEventEmail> & {
  from: string; to: string; messageId: string;
  attachments?: { filename: string; content: Buffer; contentType: string; cid: string }[];
};
type Mailer = { from: string; transport: { sendMail: (message: Mail) => Promise<{ accepted?: unknown[] }> } };
type Options = { now?: () => Date; mailer?: Mailer; siteOrigin?: string; tokenKey?: string; enqueueReminders?: boolean };
type DeliveryStatus = 'sent' | 'pending' | 'failed' | 'uncertain' | 'cancelled';
type RecoverDelivery = (error: unknown) => Promise<{ error: string; delayMinutes: number } | null>;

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
  const site = eventsPublicSite(options.siteOrigin);
  const key = options.tokenKey ?? process.env.EVENTS_TOKEN_SECRET;
  if (!site || !key) return;
  const clock = options.now ?? (() => new Date());
  const microsoft = options.mailer ? null : eventsMicrosoftMail(db);
  const smtp = options.mailer || microsoft ? null : configuredEventMailer();
  if (!options.mailer && !microsoft && !smtp) return;
  if (options.enqueueReminders !== false) await eventsRpc(db, 'events_enqueue_reminders', { p_now: clock().toISOString() });

  if (microsoft) {
    const connection = await microsoft.credentials();
    if (!connection || !await microsoft.capacity(connection)) return;
    const transport = marketingTransport(connection.smtp);
    const recover: RecoverDelivery = async error => {
      const failure = error as { responseCode?: unknown; response?: string } | null;
      const code = Number(failure?.responseCode);
      if (code === 535) {
        await microsoft.invalidate(connection);
        return { error: 'smtp_microsoft_reconnect', delayMinutes: 1 };
      }
      const dailyLimit = code === 550 && /\b5\.7\.233\b/.test(failure?.response ?? '');
      if (code === 432 || code === 454 || dailyLimit) {
        const delayMinutes = dailyLimit ? 60 : 1;
        await microsoft.defer(connection, delayMinutes * 60);
        return { error: 'smtp_microsoft_throttled', delayMinutes };
      }
      return null;
    };
    try {
      await deliverBatch(db, { from: connection.smtp.from, transport }, site, key, clock, 1, recover);
    } finally {
      transport.close();
    }
    return;
  }

  const mailer = options.mailer ?? smtp;
  if (mailer) {
    try {
      await deliverBatch(db, mailer, site, key, clock, 40);
    } finally {
      smtp?.transport.close();
    }
  }
}

async function deliverBatch(db: SupabaseClient, mailer: Mailer, site: string, key: string, clock: () => Date,
  limit: number, recover?: RecoverDelivery) {
  // A bounded batch gives each process a chance to yield. Each item is claimed just before sending.
  for (let index = 0; index < limit; index++) {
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
    let delayMinutes = Math.min(120, 5 * 2 ** delivery.attempts);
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
          const recovery = await recover?.(failure);
          if (recovery) {
            status = 'pending';
            error = recovery.error;
            delayMinutes = recovery.delayMinutes;
          } else {
            status = classifyEventSmtpError(failure, delivery.attempts);
            const smtpCode = Number((failure as { responseCode?: unknown } | null)?.responseCode);
            error = status === 'uncertain' ? 'smtp_uncertain' : 'smtp_' + smtpCode;
          }
        }
      }
    }
    if (status === 'pending') next = new Date(clock().getTime() + delayMinutes * 60_000).toISOString();
    await eventsRpc(db, 'events_finish_delivery', {
      p_id: delivery.id, p_token: token, p_status: status, p_error: error, p_next_attempt_at: next, p_now: clock().toISOString(),
    });
  }
}
