import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { createClient } from '@supabase/supabase-js';
import adminEvents from '../src/routes/admin/events-routes';
import publicEvents from '../src/routes/public/events-routes';
import { runEventEmailDeliveries } from '../src/jobs/event-email-deliveries';
import { createEventToken } from '../src/services/events-tokens';

const fixtureUrl = process.env.EVENTS_TEST_POSTGREST_URL;
const fixtureJwt = process.env.EVENTS_TEST_SERVICE_JWT;

test('event journey through Fastify, PostgREST, PostgreSQL and SMTP', { skip: !fixtureUrl || !fixtureJwt }, async () => {
  // This fixture writes synthetic records, and only accepts a disposable loopback database.
  const base = new URL(fixtureUrl!);
  assert.ok(['localhost', '127.0.0.1'].includes(base.hostname));
  const db = createClient(base.origin, fixtureJwt!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(String(input).replace('/rest/v1/', '/'), init) },
  });
  const app = Fastify();
  const actor = randomUUID();
  const slug = 'integration-' + randomUUID();
  const siteUrl = 'https://events.example';
  const proxyKey = 'test-event-proxy-secret-long-key';
  const tokenKey = 'test-event-token-secret-long-key';
  let time = '2026-12-09T12:00:00.000Z';
  const clock = () => new Date(time);
  app.decorate('supabaseAdmin', db);
  app.decorate('authenticate', async request => { request.user = { user: { id: actor, role: 'admin' } }; });
  app.register(publicEvents, { prefix: '/api/public/events', proxyKey, tokenKey, clock, mailReady: true });
  app.register(adminEvents, { prefix: '/api/admin/events', tokenKey, siteUrl, clock });
  type SentMail = { to: string; subject: string; text: string; attachments?: { content: Buffer }[] };
  const sent: SentMail[] = [];
  const mailer = { from: 'service@fixture.example', transport: {
    async sendMail(message: SentMail) {
      sent.push(message);
      return { accepted: [message.to] };
    },
  } };
  const processMail = () => runEventEmailDeliveries(db, { now: clock, mailer, siteOrigin: siteUrl, tokenKey });
  const admin = '/api/admin/events';
  const publicPath = '/api/public/events/' + slug;
  const headers = { 'x-events-proxy-key': proxyKey, 'x-events-client-ip': '192.0.2.32' };
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers });
  const verify = async (email: string) => {
    const message = sent.find(item => item.to === email && item.subject.startsWith('Verifique'));
    const token = message?.text.match(/#token=(\S+)/)?.[1];
    assert.ok(token);
    const result = await post(publicPath + '/verify-email', { token });
    assert.equal(result.statusCode, 200, result.body);
    return token;
  };

  let eventId = '';
  try {
    const create = await post(admin, {
      slug, title: 'Encontro de teste', description: 'Tecnologia para negócios', coverUrl: 'https://test.example/capa.png',
      startsAt: '2026-12-12T13:00:00Z', endsAt: '2026-12-12T16:00:00Z', registrationDeadline: '2026-12-12T12:00:00Z',
      venueName: 'Sede', venueAddress: 'Rua de teste, 1', suitableAudience: 'Sócios e gestores', capacity: 2,
      program: [{ time: '10:00', title: 'Abertura' }], donation: { amount: '2', unit: 'kg' },
    });
    assert.equal(create.statusCode, 201, create.body);
    eventId = create.json().id;
    const eventAdmin = admin + '/' + eventId;
    assert.equal((await app.inject(publicPath)).statusCode, 404);
    const publish = await post(eventAdmin + '/publish', {});
    assert.equal(publish.statusCode, 200, publish.body);
    assert.deepEqual((await app.inject(publicPath)).json().donation, { amount: '2', unit: 'kg' });
    const listing = await app.inject('/api/public/events');
    assert.ok(listing.json().events.some((item: { slug: string }) => item.slug === slug));

    const early = 'ana_silva@corp-fixture.example';
    const late = 'bruno@corp-fixture.example';
    for (const [email, fullName, marketingOptIn] of [[early, "Ana D'Ávila", true], [late, 'Bruno Teste', false]] as const) {
      const payload = { fullName, email, phone: '11999990000', company: 'Empresa Teste', jobTitle: 'Gestão', marketingOptIn, attribution: { source: 'linkedin' } };
      const entry = await post(publicPath + '/registrations', payload);
      assert.equal(entry.statusCode, 202, entry.body);
    }
    await processMail();
    assert.equal(sent.length, 2);
    const firstVerification = await verify(early);
    await verify(late);
    assert.equal((await post(publicPath + '/verify-email', { token: firstVerification })).statusCode, 200);

    const queueResponse = await app.inject(eventAdmin + '/registrations?status=pending_review&query=Ana&marketingOptIn=true');
    assert.equal(queueResponse.statusCode, 200, queueResponse.body);
    assert.equal(queueResponse.json().total, 1);
    const ana = queueResponse.json().registrations[0];
    assert.equal(ana.status, 'pending_review');
    assert.equal(ana.emailDeliveries[0].status, 'sent');
    const approve = (id: string) => post(eventAdmin + '/registrations/' + id + '/decision', { decision: 'approve' });
    time = '2026-12-11T12:30:00.000Z';
    const approval = await approve(ana.id);
    assert.equal(approval.statusCode, 200, approval.body);
    await processMail();
    const ticketEmail = sent.find(item => item.to === early && item.subject.startsWith('Seu ingresso'));
    const ticketToken = ticketEmail?.text.match(/#token=(\S+)/)?.[1];
    assert.ok(ticketToken);
    const ticket = await post(publicPath + '/ticket', { token: ticketToken });
    assert.equal(ticket.statusCode, 200, ticket.body);
    assert.match(ticket.json().qrCodeDataUrl, /^data:image\/png;base64,/);
    assert.equal(ticket.json().qrCodeDataUrl, 'data:image/png;base64,' + ticketEmail?.attachments?.[0]?.content.toString('base64'));

    time = '2026-12-11T13:00:00.000Z';
    await processMail();
    assert.deepEqual(sent.filter(item => item.subject.startsWith('Lembrete')).map(item => item.to), [early]);
    time = '2026-12-11T13:01:00.000Z';
    const lateList = await app.inject(eventAdmin + '/registrations?query=Bruno');
    const lateApproval = await approve(lateList.json().registrations[0].id);
    assert.equal(lateApproval.statusCode, 200, lateApproval.body);
    await processMail();
    assert.equal(sent.filter(item => item.subject.startsWith('Lembrete')).length, 1);
    assert.match(sent.find(item => item.to === late && item.subject.startsWith('Seu ingresso'))!.text, /2 kg de alimentos não perecíveis/);

    time = '2026-12-12T12:15:00.000Z';
    const qrId = await db.from('event_registrations').select('ticket_id').eq('id', ana.id).single();
    assert.equal(qrId.error, null);
    const code = createEventToken(tokenKey, 'check-in', eventId, qrId.data!.ticket_id);
    const lookup = await post(eventAdmin + '/check-in/lookup', { qrToken: code });
    assert.equal(lookup.statusCode, 200, lookup.body);
    assert.equal(lookup.json().participants[0].id, ana.id);
    const manualByEmail = await post(eventAdmin + '/check-in/lookup', { query: early.toUpperCase() });
    assert.equal(manualByEmail.statusCode, 200, manualByEmail.body);
    assert.equal(manualByEmail.json().participants[0]?.id, ana.id);
    const manualByName = await post(eventAdmin + '/check-in/lookup', { query: "Ana D'Ávila" });
    assert.equal(manualByName.statusCode, 200, manualByName.body);
    assert.equal(manualByName.json().participants[0]?.id, ana.id);
    assert.equal((await post(eventAdmin + '/check-in', { registrationId: ana.id, donationReceived: false })).statusCode, 422);
    const entries = await Promise.all([true, true].map(donationReceived => post(eventAdmin + '/check-in', { registrationId: ana.id, donationReceived })));
    assert.deepEqual(entries.map(entry => entry.json().outcome).sort(), ['already_checked_in', 'recorded']);
    const summary = await app.inject(eventAdmin + '/summary');
    assert.deepEqual(summary.json(), { requests: 2, approved: 2, present: 1, donations: 1, bySource: [{ source: 'linkedin', requests: 2, approved: 2, present: 1 }] });
    const csv = await app.inject(eventAdmin + '/registrations.csv?marketingOptIn=true');
    assert.equal(csv.statusCode, 200, csv.body);
    assert.match(csv.body, /Ana D'Ávila/);
    assert.doesNotMatch(csv.body, /Bruno Teste/);
  } finally {
    if (eventId) await db.from('events').delete().eq('id', eventId);
    await app.close();
  }
});
