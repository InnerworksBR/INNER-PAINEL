import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import Fastify from 'fastify';
import adminEvents from '../src/routes/admin/events-routes';
import publicEvents from '../src/routes/public/events-routes';
import { runEventEmailDeliveries } from '../src/jobs/event-email-deliveries';

const eventId = '43c7eb7d-41df-49ea-9836-a0638dd97c78';
const registrationId = 'bea4eac7-5dbd-4c9c-aa7e-7fd644e4ca93';
const ticketId = '7ed552b8-418b-4ead-8c8b-3558a407fc13';
const now = () => new Date('2026-12-04T13:01:00Z');

function workerFixture(kind: 'verification' | 'confirmation' | 'reminder' = 'confirmation') {
  const finalized: Record<string, unknown>[] = [];
  let claimed = false;
  const db = {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === 'events_enqueue_reminders') return { data: 1, error: null };
      if (name === 'events_finish_delivery') {
        finalized.push(args);
        return { data: true, error: null };
      }
      assert.equal(name, 'events_claim_delivery');
      if (claimed) return { data: null, error: null };
      claimed = true;
      return { data: { id: 'delivery', event_id: eventId, registration_id: registrationId, kind, generation: 1, attempts: 1,
        reminder_for_date: kind === 'reminder' ? '2026-12-06' : null }, error: null };
    },
    from(table: string) {
      const query = {
        select() { return query; }, eq() { return query; },
        async maybeSingle() {
          return { data: table === 'events'
            ? { id: eventId, slug: 'encontro', title: 'Encontro', status: 'published', starts_at: '2026-12-05T13:00:00Z', ends_at: '2026-12-05T17:00:00Z', program: [] }
            : { id: registrationId, full_name: 'Patricia Teste', email: 'patricia@testcorp.example', status: kind === 'verification' ? 'pending_email' : 'approved',
                ticket_id: ticketId, verification_generation: 2, verification_expires_at: '2026-12-05T00:00:00Z' }, error: null };
        },
      };
      return query;
    },
  } as unknown as SupabaseClient;
  return { db, finalized };
}

test('worker sends the same approved ticket link and records only accepted SMTP results', async () => {
  const { db, finalized } = workerFixture();
  let text = '';
  let png: Buffer | undefined;
  await runEventEmailDeliveries(db, { siteOrigin: 'https://events.example', tokenKey: 'fixture-signing-key',
    now, mailer: { from: 'sender@example.com', transport: { async sendMail(mail) {
      text = mail.text;
      png = mail.attachments?.[0]?.content;
      return { accepted: ['patricia@testcorp.example'] };
    } } },
  });
  assert.match(text, /https:\/\/events.example\/eventos\/encontro\/ingresso#token=view\./);
  assert.equal(png?.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(finalized[0].p_status, 'sent');
});

test('worker cancels rather than sending a claimed reminder after the event moves', async () => {
  const { db, finalized } = workerFixture('reminder');
  let sends = 0;
  await runEventEmailDeliveries(db, { siteOrigin: 'https://events.example', tokenKey: 'fixture-signing-key',
    now, mailer: { from: 'sender@example.com', transport: { async sendMail() { sends++; return { accepted: [] }; } } },
  });
  assert.equal(sends, 0);
  assert.equal(finalized[0].p_status, 'cancelled');
  assert.equal(finalized[0].p_error, 'reminder_rescheduled');
});

test('worker does not deliver a stale verification generation', async () => {
  const { db, finalized } = workerFixture('verification');
  let sends = 0;
  await runEventEmailDeliveries(db, { siteOrigin: 'https://events.example', tokenKey: 'fixture-signing-key',
    now, mailer: { from: 'sender@example.com', transport: { async sendMail() { sends++; return { accepted: [] }; } } },
  });
  assert.equal(sends, 0);
  assert.equal(finalized[0].p_status, 'cancelled');
});

test('worker schedules known temporary errors and holds outcomes of unknown SMTP acceptance', async () => {
  for (const [error, status] of [[{ responseCode: 451 }, 'pending'], [{ code: 'ECONNRESET' }, 'uncertain']] as const) {
    const { db, finalized } = workerFixture();
    await runEventEmailDeliveries(db, { siteOrigin: 'https://events.example', tokenKey: 'fixture-signing-key',
      now, mailer: { from: 'sender@example.com', transport: { async sendMail() { throw error; } } },
    });
    assert.equal(finalized[0].p_status, status);
    assert.equal(finalized[0].p_next_attempt_at, status === 'pending' ? '2026-12-04T13:11:00.000Z' : null);
  }
});

test('a caixa conectada por um administrador envia os e-mails de Eventos e pausa a fila se o login for revogado', async t => {
  const old = { ...process.env };
  Object.assign(process.env, {
    SITE_MARKETING_MICROSOFT_TENANT_ID: 'bc908162-7310-4e53-8c9e-a13e9c821c5d',
    SITE_MARKETING_MICROSOFT_CLIENT_ID: '13cd1e4a-9ad8-4a17-a740-0d0c0a388458',
    SITE_MARKETING_MICROSOFT_CLIENT_SECRET: 'entra-test-secret',
    SITE_MARKETING_PANEL_ORIGIN: 'https://portal.example',
    EVENTS_PUBLIC_SITE_URL: 'https://events.example',
    EVENTS_TOKEN_SECRET: 'test-event-signing-key-long-enough',
    SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', SMTP_FROM: '',
  });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
  });

  const actorId = '50150a8d-890c-445d-9a42-d0d320e071cf';
  const { db, finalized } = workerFixture();
  let owner = actorId;
  let pending: Record<string, unknown> = {};
  let connected: Record<string, unknown> | null = null;
  const originalRpc = db.rpc.bind(db);
  db.rpc = (async (name: string, args: Record<string, unknown>) => {
    if (name !== 'events_microsoft_mail') return originalRpc(name, args);
    const input = args.p_data as Record<string, unknown>;
    const status = () => ({ connected: Boolean(connected), mailbox: connected?.mailbox ?? null, username: connected?.username ?? null });
    let data: unknown;
    switch (args.p_operation) {
      case 'status': data = status(); break;
      case 'begin': pending = { ...input, id: 'pending-login' }; data = true; break;
      case 'take': data = input.actor === pending.actor && input.stateHash === pending.stateHash ? pending : null; break;
      case 'connect': connected = { ...input, id: 'connection' }; data = true; break;
      case 'credentials': data = connected; break;
      case 'reserve': data = Boolean(connected); break;
      case 'invalidate': connected = null; data = true; break;
      default: assert.fail('Unexpected OAuth operation ' + args.p_operation);
    }
    return { data, error: null };
  }) as typeof db.rpc;
  const app = Fastify();
  t.after(() => app.close());
  app.decorate('supabaseAdmin', db);
  app.decorate('authenticate', async request => { request.user = { user: { id: owner, role: request.headers['x-fixture-role'] as string ?? 'admin' } }; });
  app.register(adminEvents, { prefix: '/api/admin/events' });
  app.register(publicEvents, { prefix: '/api/public/events', proxyKey: 'test-event-proxy-secret' });
  const endpoint = '/api/admin/events/email';
  const registration = '/api/public/events/encontro/registrations';
  const headers = { 'x-events-proxy-key': 'test-event-proxy-secret' };
  assert.equal((await app.inject({ method: 'POST', url: registration, headers, payload: {} })).statusCode, 503);
  assert.equal((await app.inject({ url: endpoint, headers: { 'x-fixture-role': 'user' } })).statusCode, 403);
  assert.deepEqual((await app.inject(endpoint)).json(), { configured: true, connected: false, mailbox: null, username: null, mode: 'microsoft' });

  const response = await app.inject({ method: 'POST', url: endpoint + '/microsoft/start',
    payload: { mailbox: 'eventos@empresa.test', username: 'operador@empresa.test' } });
  assert.equal(response.statusCode, 200, response.body);
  const url = new URL(response.json().authorizationUrl);
  assert.equal(url.origin, 'https://login.microsoftonline.com');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://portal.example/admin/eventos/email');
  assert.equal(url.searchParams.get('login_hint'), 'operador@empresa.test');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');

  const code = 'synthetic-code';
  const finish = () => app.inject({ method: 'POST', url: endpoint + '/microsoft/finish',
    payload: { code, state: url.searchParams.get('state') } });
  owner = registrationId;
  assert.equal((await finish()).statusCode, 422);
  owner = actorId;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = init.body as URLSearchParams;
    assert.equal(body.get('code_verifier'), pending.verifier);
    assert.equal(body.get('code'), code);
    return Response.json({ access_token: 'test-token', refresh_token: 'test-refresh', expires_in: 3600 });
  });
  let sent: { from: string; to: string; attachments: { cid: string }[] } | undefined;
  t.mock.method(nodemailer, 'createTransport', options => {
    assert.equal(options.host, 'smtp.office365.com');
    assert.equal(options.requireTLS, true);
    assert.equal(options.auth.accessToken, 'test-token');
    return {
      async verify() { return true; },
      async sendMail(mail) {
        sent = mail;
        throw Object.assign(new Error('rejected before delivery'), { responseCode: 535 });
      },
      close() {},
    };
  });
  const finishResponse = await finish();
  assert.equal(finishResponse.statusCode, 200, finishResponse.body);
  assert.deepEqual(finishResponse.json(), { configured: true, connected: true, mailbox: 'eventos@empresa.test', username: 'operador@empresa.test', mode: 'microsoft' });
  assert.equal((await app.inject({ method: 'POST', url: registration, headers, payload: {} })).statusCode, 422);
  await runEventEmailDeliveries(db, { now });
  assert.equal(sent?.from, 'eventos@empresa.test');
  assert.equal(sent?.to, 'patricia@testcorp.example');
  assert.equal(sent?.attachments[0].cid, 'event-ticket');
  assert.equal(finalized[0].p_status, 'pending');
  assert.equal(finalized[0].p_error, 'smtp_microsoft_reconnect');
  assert.equal((await app.inject({ method: 'POST', url: registration, headers, payload: {} })).statusCode, 503);
});
