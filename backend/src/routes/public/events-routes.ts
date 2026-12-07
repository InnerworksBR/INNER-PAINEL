import { isIP } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { eventsMicrosoftMail, eventSmtpSettings } from '../../services/events-mail';
import {
  approvedCounts, EventError, eventObject, eventSlug, eventsErrorHandler, eventsPublicSite, eventsRpc,
  parseEventRegistration, publicEvent, type EventRegistrationRow, type EventRow,
} from '../../services/events-service';
import { eventQrPng } from '../../services/events-ticket';
import { eventDigest, readEventToken, sameEventSecret } from '../../services/events-tokens';

type Options = { proxyKey?: string; tokenKey?: string; mailReady?: boolean; clock?: () => Date };
type Params = { Params: { slug: string } };

export default async function publicEventsRoutes(fastify: FastifyInstance, options: Options) {
  const db = fastify.supabaseAdmin;
  const proxyKey = options.proxyKey ?? process.env.EVENTS_PROXY_KEY ?? '';
  const tokenKey = options.tokenKey ?? process.env.EVENTS_TOKEN_SECRET ?? '';
  const site = eventsPublicSite();
  const microsoft = eventsMicrosoftMail(db);
  const clock = options.clock ?? (() => new Date());
  const readPublished = async (slug: string) => {
    const { data, error } = await db.from('events').select('*').eq('slug', eventSlug(slug)).eq('status', 'published').maybeSingle();
    if (error) throw new Error('Could not load public event');
    if (!data) throw new EventError('event_not_found');
    return data as EventRow;
  };
  const authorizeProxy = (header: unknown) => {
    if (!proxyKey || !tokenKey) throw new EventError('unavailable');
    if (!sameEventSecret(proxyKey, header)) throw new EventError('proxy_denied');
  };
  fastify.setErrorHandler(eventsErrorHandler);
  fastify.addHook('onRequest', async (_request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    reply.header('Referrer-Policy', 'no-referrer');
  });
  fastify.get('/', async () => {
    const now = clock().toISOString();
    const { data, error } = await db.from('events').select('*').eq('status', 'published').gte('ends_at', now).order('starts_at').limit(100);
    if (error) throw new Error('Could not list public events');
    const events = (data ?? []) as EventRow[];
    const counts = await approvedCounts(db, events.map(event => event.id));
    return { events: events.map(event => publicEvent(event, counts.get(event.id) ?? 0, now)) };
  });
  fastify.get<Params>('/:slug', async request => {
    const event = await readPublished(request.params.slug);
    const counts = await approvedCounts(db, [event.id]);
    return publicEvent(event, counts.get(event.id) ?? 0, clock().toISOString());
  });
  fastify.post<Params>('/:slug/registrations', { bodyLimit: 8192 }, async (request, reply) => {
    authorizeProxy(request.headers['x-events-proxy-key']);
    const mailReady = options.mailReady ?? Boolean(site && (microsoft ? (await microsoft.status()).connected : eventSmtpSettings()));
    if (!mailReady) throw new EventError('unavailable');
    const visitor = request.headers['x-events-client-ip'];
    const ip = typeof visitor === 'string' && isIP(visitor) ? visitor : 'shared-site-proxy';
    const data = parseEventRegistration(request.body, tokenKey);
    await eventsRpc(db, data.promo_code_hash ? 'events_submit_with_promo' : 'events_submit', {
      p_slug: eventSlug(request.params.slug),
      p_data: data,
      p_ip_key: eventDigest(proxyKey, 'registration:' + ip),
      p_now: clock().toISOString(),
    });
    return reply.code(202).send({ accepted: true });
  });
  fastify.post<Params>('/:slug/verify-email', { bodyLimit: 1024 }, async request => {
    authorizeProxy(request.headers['x-events-proxy-key']);
    const now = clock();
    const token = readEventToken(tokenKey, 'verify', eventObject(request.body).token, now);
    if (!token) throw new EventError('verification_invalid');
    const event = await readPublished(request.params.slug);
    if (event.id !== token.eventId) throw new EventError('verification_invalid');
    const approvedAutomatically = await eventsRpc<boolean>(db, 'events_verify_with_promo', {
      p_event_id: event.id, p_registration_id: token.subjectId, p_generation: token.generation, p_now: now.toISOString(),
    });
    return { verified: true, ...(approvedAutomatically && { approvedAutomatically: true }) };
  });
  fastify.post<Params>('/:slug/ticket', { bodyLimit: 1024 }, async request => {
    authorizeProxy(request.headers['x-events-proxy-key']);
    const token = readEventToken(tokenKey, 'view', eventObject(request.body).token);
    if (!token) throw new EventError('ticket_unavailable');
    const event = await readPublished(request.params.slug);
    if (event.id !== token.eventId) throw new EventError('ticket_unavailable');
    const { data, error } = await db.from('event_registrations').select('full_name').eq('event_id', event.id)
      .eq('ticket_id', token.subjectId).eq('status', 'approved').maybeSingle();
    if (error) throw new Error('Could not load ticket');
    if (!data) throw new EventError('ticket_unavailable');
    const counts = await approvedCounts(db, [event.id]);
    const qr = await eventQrPng(tokenKey, event.id, token.subjectId);
    return {
      firstName: (data as Pick<EventRegistrationRow, 'full_name'>).full_name.trim().split(/\s+/)[0],
      event: publicEvent(event, counts.get(event.id) ?? 0, clock().toISOString()),
      qrCodeDataUrl: 'data:image/png;base64,' + qr.toString('base64'),
    };
  });
}
