import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyError, FastifyInstance, FastifyRequest } from 'fastify';
import { verifyAdmin } from '../../hooks/auth-hook';
import type { JWTPayload } from '../../types';
import { writeAdminAuditLog } from '../../services/audit-service';
import {
  adminEvent, EventError, eventDonation, eventLocalDate, eventObject, eventsErrorHandler, eventsPublicSite, eventsRpc,
  eventUuid, parseEventDraft, parseEventPromoCode, type EventRegistrationRow, type EventRow,
} from '../../services/events-service';
import { eventCheckInParticipants, eventFilters, eventRegistrationCsv, eventSearch, eventSummary, listEventRegistrations } from '../../services/events-admin';
import { eventMailStatus, eventsMicrosoftMail } from '../../services/events-mail';
import QRCode from 'qrcode';
import { readEventToken } from '../../services/events-tokens';
import { MarketingError } from '../../services/site-marketing';
import { ArticleRequestError } from '../../services/site-article-content';
import { readArticleImage } from '../../services/site-article-images';

type Options = { tokenKey?: string; siteUrl?: string; clock?: () => Date };
type EventParams = { Params: { id: string } };
type RegistrationParams = { Params: { id: string; registrationId: string } };
type ListParams = EventParams & { Querystring: Record<string, unknown> };
type CheckInResult = { outcome: 'recorded' | 'already_checked_in'; checked_in_at: string; donation_received: boolean };

const actor = (request: FastifyRequest) => (request.user as JWTPayload).user.id;
export default async function adminEventsRoutes(fastify: FastifyInstance, options: Options) {
  const db = fastify.supabaseAdmin;
  const site = eventsPublicSite(options.siteUrl);
  const tokenKey = options.tokenKey ?? process.env.EVENTS_TOKEN_SECRET ?? '';
  const now = () => (options.clock?.() ?? new Date()).toISOString();
  const readEvent = async (input: string) => {
    const { data, error } = await db.from('events').select('*').eq('id', eventUuid(input)).maybeSingle();
    if (error) throw new Error('Could not load event');
    if (!data) throw new EventError('event_not_found');
    return data as EventRow;
  };
  const saveEvent = (id: string | null, input: unknown) => {
    const data = parseEventDraft(input, tokenKey);
    const operation = Object.hasOwn(data, 'promo_code_hash') ? 'events_save_with_promo' : 'events_save';
    return eventsRpc<EventRow>(db, operation, { p_id: id, p_data: data, p_now: now() });
  };
  const audit = (request: FastifyRequest, id: string, action: string, summary: string, metadata?: Record<string, unknown>) =>
    writeAdminAuditLog(db, request, { action, entityType: 'event', entityId: id, summary, metadata });
  fastify.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'private, no-store'); });
  fastify.addHook('preHandler', fastify.authenticate);
  fastify.addHook('preHandler', verifyAdmin);
  fastify.setErrorHandler(eventsErrorHandler);

  await fastify.register(async routes => {
    const microsoft = eventsMicrosoftMail(db);
    function requireMicrosoft() {
      if (!microsoft) throw new EventError('unavailable', 'Cadastre o aplicativo Microsoft Entra para habilitar o login.');
      return microsoft;
    }
    routes.setErrorHandler<FastifyError>((error, request, reply) => {
      if (error instanceof MarketingError) return reply.code(error.statusCode).send({ error: error.message });
      return eventsErrorHandler(error, request, reply);
    });
    routes.get('/email', async () => eventMailStatus(microsoft));
    routes.post('/email/microsoft/start', { bodyLimit: 4096 }, async request =>
      requireMicrosoft().start(actor(request), request.body));
    routes.post('/email/microsoft/finish', { bodyLimit: 16384 }, async request => {
      const status = await requireMicrosoft().complete(actor(request), request.body);
      return { ...status, mode: 'microsoft' };
    });
    routes.delete('/email/microsoft', async (_request, reply) => {
      await requireMicrosoft().disconnect();
      return reply.code(204).send();
    });
  });

  fastify.get('/', async () => {
    const { data, error } = await db.from('events').select('*').order('created_at', { ascending: false }).limit(500);
    if (error) throw new Error('Could not list events');
    return { events: ((data ?? []) as EventRow[]).map(row => adminEvent(row, site)) };
  });
  fastify.post('/', { bodyLimit: 32_768 }, async (request, reply) => {
    const row = await saveEvent(null, request.body);
    return reply.code(201).send(adminEvent(row, site));
  });
  fastify.post('/cover', async (request, reply) => {
    const storage = db.storage.from('event-covers');
    const path = randomUUID() + '.webp';
    const { data: { publicUrl: coverUrl } } = storage.getPublicUrl(path);
    if (!coverUrl.startsWith('https://')) throw new EventError('unavailable');

    const { data } = await readArticleImage(request).catch(error => {
      if (error instanceof ArticleRequestError) {
        throw new EventError(error.statusCode === 413 ? 'cover_too_large' : 'invalid_input', error.message);
      }
      throw error;
    });
    const { error } = await storage.upload(path, data, { upsert: false, contentType: 'image/webp' });
    if (error) throw new Error('Could not store event cover', { cause: error });

    return reply.code(201).send({ coverUrl });
  });
  fastify.get<EventParams>('/:id', async request => adminEvent(await readEvent(request.params.id), site));
  fastify.get<EventParams>('/:id/share-qr', async (request, reply) => {
    const event = await readEvent(request.params.id);
    if (event.status !== 'published') throw new EventError('event_not_found');
    const { publicUrl } = adminEvent(event, site);
    if (!publicUrl) throw new EventError('unavailable');
    const png = await QRCode.toBuffer(publicUrl, { type: 'png', width: 640, margin: 4, errorCorrectionLevel: 'M' });
    return reply.type('image/png').header('X-Content-Type-Options', 'nosniff').send(png);
  });
  fastify.get<EventParams>('/:id/promo-codes', async request => {
    const event = await readEvent(request.params.id);
    return { promoCodes: await eventsRpc(db, 'events_list_promo_codes', { p_event_id: event.id }) };
  });
  fastify.post<EventParams>('/:id/promo-codes', { bodyLimit: 1024 }, async (request, reply) => {
    const id = eventUuid(request.params.id);
    const { hash, hint, label } = parseEventPromoCode(request.body, tokenKey);
    const code = await eventsRpc(db, 'events_create_promo_code', {
      p_event_id: id, p_hash: hash, p_hint: hint, p_label: label, p_now: now(),
    });
    return reply.code(201).send(code);
  });
  fastify.delete<{ Params: { id: string; codeId: string } }>('/:id/promo-codes/:codeId', async (request, reply) => {
    await eventsRpc(db, 'events_revoke_promo_code', {
      p_event_id: eventUuid(request.params.id), p_code_id: eventUuid(request.params.codeId), p_now: now(),
    });
    return reply.code(204).send();
  });
  fastify.patch<EventParams>('/:id', { bodyLimit: 32_768 }, async request => {
    const row = await saveEvent(eventUuid(request.params.id), request.body);
    return adminEvent(row, site);
  });
  fastify.delete<EventParams>('/:id', async (request, reply) => {
    const id = eventUuid(request.params.id);
    const removed = await eventsRpc<boolean>(db, 'events_delete', { p_event_id: id });
    if (removed) await audit(request, id, 'event_delete', 'Evento excluído');
    return reply.code(204).send();
  });
  fastify.post<EventParams>('/:id/publish', async request => {
    const id = eventUuid(request.params.id);
    const row = await eventsRpc<EventRow>(db, 'events_publish', { p_event_id: id, p_now: now() });
    await audit(request, id, 'event_publish', 'Evento publicado');
    return adminEvent(row, site);
  });
  fastify.get<ListParams>('/:id/registrations', async request => {
    const event = await readEvent(request.params.id);
    const page = Math.min(10000, Math.max(1, Number.parseInt(String(request.query.page ?? '1'), 10) || 1));
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(request.query.pageSize ?? '25'), 10) || 25));
    return listEventRegistrations(db, event.id, eventLocalDate(event.starts_at), eventFilters(request.query), page, pageSize);
  });
  fastify.get<ListParams>('/:id/registrations.csv', async (request, reply) => {
    const event = await readEvent(request.params.id);
    const csv = eventRegistrationCsv(db, event.id, eventFilters(request.query));
    const start = await csv.next(); // Surface database errors before transmitting download headers.
    await audit(request, event.id, 'event_export', 'Inscrições exportadas');
    async function* body() {
      if (!start.done) yield start.value;
      yield* csv;
    }
    return reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="inscricoes-' + event.slug + '.csv"').send(Readable.from(body()));
  });
  fastify.get<EventParams>('/:id/summary', async request => {
    const event = await readEvent(request.params.id);
    return eventSummary(db, event.id);
  });
  fastify.post<RegistrationParams>('/:id/registrations/:registrationId/decision', { bodyLimit: 1024 }, async request => {
    const id = eventUuid(request.params.id);
    const registrationId = eventUuid(request.params.registrationId);
    const decision = eventObject(request.body).decision;
    if (decision !== 'approve' && decision !== 'reject') throw new EventError('invalid_input');
    const row = await eventsRpc<EventRegistrationRow>(db, 'events_decide', {
      p_event_id: id, p_registration_id: registrationId, p_decision: decision, p_actor_id: actor(request), p_now: now(),
    });
    await audit(request, id, 'event_registration_' + decision, 'Decisão sobre inscrição', { registrationId });
    return { status: row.status };
  });
  fastify.post<RegistrationParams>('/:id/registrations/:registrationId/resend-ticket', { bodyLimit: 1024 }, async request => {
    const id = eventUuid(request.params.id);
    const registrationId = eventUuid(request.params.registrationId);
    const requestId = eventUuid(eventObject(request.body).requestId);
    await eventsRpc(db, 'events_resend_ticket', { p_event_id: id, p_registration_id: registrationId, p_request_id: requestId, p_now: now() });
    await audit(request, id, 'event_ticket_resend', 'Reenvio de ingresso solicitado', { registrationId });
    return { accepted: true };
  });
  fastify.post<EventParams>('/:id/check-in/lookup', { bodyLimit: 1024 }, async request => {
    const event = await readEvent(request.params.id);
    if (event.status !== 'published') throw new EventError('event_not_found');
    const input = eventObject(request.body);
    let lookup: { ticketId: string } | { query: string };
    if ('qrToken' in input) {
      const token = readEventToken(tokenKey, 'check-in', input.qrToken);
      if (!token || token.eventId !== event.id) throw new EventError('ticket_unavailable');
      lookup = { ticketId: token.subjectId };
    } else {
      const query = eventSearch(input.query);
      if (query.length < 2) throw new EventError('invalid_input', 'Informe ao menos duas letras do nome ou e-mail.');
      lookup = { query };
    }
    return { participants: await eventCheckInParticipants(db, event.id, lookup), donation: eventDonation(event) };
  });
  fastify.post<EventParams>('/:id/check-in', { bodyLimit: 1024 }, async request => {
    const id = eventUuid(request.params.id);
    const input = eventObject(request.body);
    const registrationId = eventUuid(input.registrationId);
    if (typeof input.donationReceived !== 'boolean') throw new EventError('invalid_input');
    const result = await eventsRpc<CheckInResult>(db, 'events_check_in', {
      p_event_id: id, p_registration_id: registrationId, p_donation_received: input.donationReceived, p_actor_id: actor(request), p_now: now(),
    });
    return { outcome: result.outcome, checkedInAt: result.checked_in_at, donationReceived: result.donation_received };
  });
}
