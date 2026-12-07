import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import multipart from '../src/plugins/multipart';
import sharp from 'sharp';
import QRCode from 'qrcode';
import type { SupabaseClient } from '@supabase/supabase-js';
import publicRoutes from '../src/routes/public/events-routes';
import adminRoutes from '../src/routes/admin/events-routes';
import { createEventToken, readEventToken } from '../src/services/events-tokens';
import { buildEventEmail, classifyEventSmtpError } from '../src/services/events-mail';

const eventId = '43c7eb7d-41df-49ea-9836-a0638dd97c78';
const personId = 'bea4eac7-5dbd-4c9c-aa7e-7fd644e4ca93';
const ticketId = '7ed552b8-418b-4ead-8c8b-3558a407fc13';
const tokenKey = 'events-fixture-signing-key-safe-length';
const proxyKey = 'events-fixture-proxy-key-safe-length';
const event = {
  id: eventId, slug: 'encontro-inner', title: 'Encontro Inner', description: 'Tecnologia',
  cover_url: 'https://example.com/cover.jpg', starts_at: '2099-12-07T12:00:00Z', ends_at: '2099-12-07T15:00:00Z',
  venue_name: 'Sede', venue_address: 'Rua do Evento', suitable_audience: 'Sócios e gestores',
  program: [{ time: '09:00', title: 'Boas-vindas' }], capacity: 1, registration_deadline: '2099-12-06T12:00:00Z',
  donation_amount: 2, donation_unit: 'kg', status: 'published', published_at: '2099-11-01T12:00:00Z',
};

function fixture(status = 'published', approvedAutomatically = false) {
  const app = Fastify();
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const current = { ...event, status };
  let deleted = false;
  const covers = new Map<string, Buffer>();
  app.register(multipart);
  app.decorate('supabaseAdmin', {
    from(table: string) {
      const conditions = new Map();
      const query = {
        select: () => query,
        insert: async () => ({ error: null }),
        eq(column: string, value: unknown) { conditions.set(column, value); return query; },
        in: () => query,
        maybeSingle: async () => ({
          data: table === 'events' && !deleted && (!conditions.has('status') || conditions.get('status') === current.status)
            ? current
            : table === 'event_registrations' && conditions.get('ticket_id') === ticketId
              ? { id: personId, status: 'approved', full_name: 'Patricia Teste', ticket_id: ticketId } : null,
          error: null,
        }),
        then(resolve: (result: unknown) => unknown) {
          return Promise.resolve(resolve({ data: [{ event_id: eventId, approved_count: 1 }], error: null }));
        },
      };
      return query;
    },
    storage: {
      from(bucket: string) {
        return {
          async upload(path: string, bytes: Buffer, options: { contentType: string }) {
            assert.equal(bucket, 'event-covers');
            assert.equal(options.contentType, 'image/webp');
            covers.set(path, bytes);
            return { error: null };
          },
          getPublicUrl: (path: string) => ({ data: { publicUrl: 'https://storage.test/event-covers/' + path } }),
        };
      },
    },
    async rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      if (name === 'events_read_published') {
        const matches = [current.slug, 'endereco-antigo'].includes(String(args.p_slug));
        return { data: !deleted && matches && current.status === 'published' ? current : null, error: null };
      }
      if (name === 'events_create_promo_code') {
        return { data: { id: ticketId, label: args.p_label, code_hint: args.p_hint, revoked_at: null }, error: null };
      }
      if (name === 'events_save_with_promo') {
        const draft = args.p_data as Record<string, unknown>;
        return { data: { ...current, ...draft }, error: null };
      }
      if (name === 'events_verify_with_promo') return { data: approvedAutomatically, error: null };
      if (name === 'events_delete') {
        const removed = !deleted && args.p_event_id === eventId;
        if (removed) deleted = true;
        return { data: removed, error: null };
      }
      return { data: name === 'events_decide' ? { status: 'approved' } : null, error: null };
    },
  } as unknown as SupabaseClient);
  app.decorate('authenticate', async (request, reply) => {
    const role = request.headers['x-fixture-role'];
    if (!role) return reply.code(401).send();
    request.user = { user: { id: personId, role } };
  });
  app.register(publicRoutes, { prefix: '/api/public/events', proxyKey, tokenKey, mailReady: true });
  app.register(adminRoutes, { prefix: '/api/admin/events', tokenKey, siteUrl: 'https://innerworks.com.br' });
  return { app, calls, covers };
}

test('public API hides drafts and exposes configured donation and full capacity', async () => {
  const visible = fixture();
  const hidden = fixture('draft');
  try {
    const publicResponse = await visible.app.inject('/api/public/events/encontro-inner');
    assert.equal(publicResponse.statusCode, 200);
    const payload = publicResponse.json();
    assert.deepEqual(payload.donation, { amount: '2', unit: 'kg' });
    assert.equal(payload.registrationState, 'sold_out');
    assert.equal(payload.capacity, undefined);
    const oldAddress = await visible.app.inject('/api/public/events/endereco-antigo');
    assert.equal(oldAddress.statusCode, 200);
    assert.equal(oldAddress.json().slug, event.slug);
    assert.equal((await hidden.app.inject('/api/public/events/encontro-inner')).statusCode, 404);
  } finally {
    await Promise.all([visible.app.close(), hidden.app.close()]);
  }
});

test('only admins can delete a published event, which becomes unavailable', async t => {
  const { app } = fixture();
  t.after(() => app.close());
  const request = { method: 'DELETE' as const, url: '/api/admin/events/' + eventId };
  const headers = { 'x-fixture-role': 'admin' };
  assert.equal((await app.inject(request)).statusCode, 401);
  assert.equal((await app.inject({ ...request, headers: { 'x-fixture-role': 'client' } })).statusCode, 403);
  assert.equal((await app.inject({ ...request, headers })).statusCode, 204);
  assert.equal((await app.inject('/api/public/events/encontro-inner')).statusCode, 404);
  assert.equal((await app.inject({ ...request, headers })).statusCode, 204);
});

test('an admin can upload a cover, which the API stores as WebP', async t => {
  const { app, covers } = fixture();
  t.after(() => app.close());
  const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).png().toBuffer();
  const { url, headers, payload } = coverUpload(png);
  assert.equal((await app.inject({ method: 'POST', url, headers, payload })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url, headers: { ...headers, 'x-fixture-role': 'client' }, payload })).statusCode, 403);
  const response = await app.inject({ method: 'POST', url, headers: { ...headers, 'x-fixture-role': 'admin' }, payload });
  assert.equal(response.statusCode, 201);
  const coverUrl = new URL(response.json().coverUrl);
  assert.equal(coverUrl.protocol, 'https:');
  const stored = covers.get(coverUrl.pathname.split('/').pop()!);
  assert.ok(stored);
  assert.equal((await sharp(stored).metadata()).format, 'webp');
});

test('cover uploads reject invalid content and files larger than the image limit', async t => {
  const { app, covers } = fixture();
  t.after(() => app.close());
  async function upload(bytes: Buffer) {
    const { url, headers, payload } = coverUpload(bytes);
    return app.inject({ method: 'POST', url, headers: { ...headers, 'x-fixture-role': 'admin' }, payload });
  }
  const invalid = await upload(Buffer.from('<svg onload="alert(0)"/>'));
  assert.equal(invalid.statusCode, 422);
  assert.match(invalid.json().error, /JPEG, PNG ou WebP/);
  const large = await upload(Buffer.alloc(8 * 1024 * 1024 + 1));
  assert.equal(large.statusCode, 413);
  assert.match(large.json().error, /8 MB/);
  assert.equal(covers.size, 0);
});

function coverUpload(bytes: Buffer) {
  const boundary = 'event-cover-test';
  return {
    url: '/api/admin/events/cover',
    headers: { 'content-type': 'multipart/form-data; boundary=' + boundary },
    payload: Buffer.concat([
      Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="cover.png"\r\nContent-Type: image/png\r\n\r\n'),
      bytes,
      Buffer.from('\r\n--' + boundary + '--\r\n'),
    ]),
  };
}

test('registration validates corporate domain and sends normalized fields to the pending transaction', async () => {
  const { app, calls } = fixture();
  const url = '/api/public/events/encontro-inner/registrations';
  const headers = { 'x-events-proxy-key': proxyKey, 'x-events-client-ip': '192.0.2.31' };
  const payload = { fullName: 'Patricia Teste', email: 'Patricia@Teste.example', phone: '(11) 99999-9999', company: 'Teste', jobTitle: 'Gestora', marketingOptIn: false, attribution: { source: 'linkedin' } };
  try {
    assert.equal((await app.inject({ method: 'POST', url, payload })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url, headers, payload: { ...payload, email: 'p@gmail.com' } })).statusCode, 422);
    const response = await app.inject({ method: 'POST', url, headers, payload });
    assert.equal(response.statusCode, 202);
    assert.deepEqual(response.json(), { accepted: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'events_submit');
    assert.equal((calls[0].args.p_data as { email: string }).email, 'patricia@teste.example');
    assert.equal((calls[0].args.p_data as { marketing_opt_in: boolean }).marketing_opt_in, false);
    assert.notEqual(calls[0].args.p_ip_key, '192.0.2.31');
  } finally {
    await app.close();
  }
});

test('event configuration and registration use the same promotion digest without exposing the code', async t => {
  const { app, calls } = fixture();
  t.after(() => app.close());
  const request = { method: 'PATCH' as const, url: '/api/admin/events/' + eventId,
    headers: { 'x-fixture-role': 'admin' },
    payload: { title: event.title, slug: event.slug, promoCode: 'VIP-2026' } };
  const saved = await app.inject(request);
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().promoCodeConfigured, true);
  assert.doesNotMatch(saved.payload, /VIP-2026|promo_code_hash/);
  const savedData = calls.at(-1)?.args.p_data as Record<string, unknown>;
  assert.match(String(savedData.promo_code_hash), /^[a-zA-Z0-9_-]{43}$/);

  const received = await app.inject({
    method: 'POST', url: '/api/public/events/encontro-inner/registrations',
    headers: { 'x-events-proxy-key': proxyKey },
    payload: { fullName: 'Patricia Teste', email: 'patricia@teste.example', phone: '11999999999',
      company: 'Teste', jobTitle: 'Gestora', marketingOptIn: false, promoCode: '  vip-2026  ' },
  });
  assert.equal(received.statusCode, 202);
  assert.deepEqual(received.json(), { accepted: true });
  assert.equal(calls.at(-1)?.name, 'events_submit_with_promo');
  const submitted = calls.at(-1)?.args.p_data as Record<string, unknown>;
  assert.equal(submitted.promo_code_hash, savedData.promo_code_hash);
  assert.equal(submitted.promoCode, undefined);

  const removed = await app.inject({ ...request, payload: { ...request.payload, promoCode: null } });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.json().promoCodeConfigured, false);
  assert.equal((calls.at(-1)?.args.p_data as Record<string, unknown>).promo_code_hash, null);
});

test('verification reports when a valid promotion approved the registration', async t => {
  const { app } = fixture('published', true);
  t.after(() => app.close());
  const token = createEventToken(tokenKey, 'verify', eventId, personId, 1, new Date('2099-12-05T12:00:00Z'));
  const response = await app.inject({ method: 'POST', url: '/api/public/events/encontro-inner/verify-email',
    headers: { 'x-events-proxy-key': proxyKey }, payload: { token } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { verified: true, approvedAutomatically: true });
});

test('approval is restricted to admins and identifies the reviewing operator', async () => {
  const { app, calls } = fixture();
  const input = { method: 'POST' as const, url: '/api/admin/events/' + eventId + '/registrations/' + personId + '/decision', payload: { decision: 'approve' } };
  try {
    assert.equal((await app.inject(input)).statusCode, 401);
    assert.equal((await app.inject({ ...input, headers: { 'x-fixture-role': 'client' } })).statusCode, 403);
    const response = await app.inject({ ...input, headers: { 'x-fixture-role': 'admin' } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().status, 'approved');
    assert.equal(calls[0].args.p_actor_id, personId);
  } finally {
    await app.close();
  }
});

test('ticket generates a QR and rejects tokens from a different purpose or event', async () => {
  const { app } = fixture();
  const request = (token: string) => app.inject({
    method: 'POST', url: '/api/public/events/encontro-inner/ticket', headers: { 'x-events-proxy-key': proxyKey }, payload: { token },
  });
  const view = createEventToken(tokenKey, 'view', eventId, ticketId);
  const scan = createEventToken(tokenKey, 'check-in', eventId, ticketId);
  try {
    const result = await request(view);
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['cache-control'], 'private, no-store');
    assert.equal(result.json().firstName, 'Patricia');
    assert.match(result.json().qrCodeDataUrl, /^data:image\/png;base64,/);
    assert.equal((await request(scan)).statusCode, 404);
    assert.equal((await request(createEventToken(tokenKey, 'view', personId, ticketId))).statusCode, 404);
  } finally {
    await app.close();
  }
});

test('verification tokens carry one purpose, generation and expiration', () => {
  const expiry = new Date('2099-12-05T12:00:00Z');
  const token = createEventToken(tokenKey, 'verify', eventId, personId, 2, expiry);
  assert.deepEqual(readEventToken(tokenKey, 'verify', token, new Date('2099-12-05T11:59:59Z')), { eventId, subjectId: personId, generation: 2 });
  assert.equal(readEventToken(tokenKey, 'verify', token, expiry), null);
  assert.equal(readEventToken(tokenKey, 'view', token, expiry), null);
});

test('confirmation and reminder include event details, donation rule and ticket without HTML injection', () => {
  for (const kind of ['confirmation', 'reminder'] as const) {
    const message = buildEventEmail(kind, { ...event, title: '<script>Encontro</script>' }, 'Patricia Teste', 'https://example.com/ingresso#token=abc');
    assert.match(message.text, /2 kg de alimentos não perecíveis/);
    assert.match(message.text, /exceto sal e açúcar/);
    assert.match(message.text, /entrada/);
    assert.match(message.text, /09:00/);
    assert.match(message.text, /Boas-vindas/);
    assert.match(message.html, /https:\/\/example.com\/ingresso#token=abc/);
    assert.doesNotMatch(message.html, /<script>/);
  }
  assert.equal(classifyEventSmtpError({ responseCode: 451 }, 1), 'pending');
  assert.equal(classifyEventSmtpError({ responseCode: 550 }, 1), 'failed');
  assert.equal(classifyEventSmtpError({ code: 'ECONNRESET' }, 1), 'uncertain');
});

test('admins can download a QR code for the public event URL', async t => {
  const published = fixture();
  const draft = fixture('draft');
  t.after(async () => { await Promise.all([published.app.close(), draft.app.close()]); });
  const url = '/api/admin/events/' + eventId + '/share-qr';
  const headers = { 'x-fixture-role': 'admin' };

  assert.equal((await published.app.inject(url)).statusCode, 401);
  assert.equal((await published.app.inject({ url, headers: { 'x-fixture-role': 'client' } })).statusCode, 403);
  assert.equal((await draft.app.inject({ url, headers })).statusCode, 404);
  const response = await published.app.inject({ url, headers });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'image/png');
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.deepEqual(response.rawPayload, await QRCode.toBuffer('https://innerworks.com.br/eventos/encontro-inner', {
    type: 'png', width: 640, margin: 4, errorCorrectionLevel: 'M',
  }));
});

test('promo creation and revocation are scoped to the event and restricted to admins', async t => {
  const { app, calls } = fixture();
  t.after(() => app.close());
  const url = '/api/admin/events/' + eventId + '/promo-codes';
  const headers = { 'x-fixture-role': 'admin' };
  const create = { method: 'POST' as const, url, payload: { code: 'VIP-2026', label: 'Parceiros' } };
  assert.equal((await app.inject(create)).statusCode, 401);
  assert.equal((await app.inject({ ...create, headers: { 'x-fixture-role': 'client' } })).statusCode, 403);
  assert.equal((await app.inject({ ...create, headers, payload: { code: 'a' } })).statusCode, 422);
  const added = await app.inject({ ...create, headers });
  assert.equal(added.statusCode, 201);
  assert.doesNotMatch(added.payload, /VIP-2026|code_hash/);
  const { name, args } = calls.at(-1)!;
  assert.equal(name, 'events_create_promo_code');
  assert.equal(args.p_event_id, eventId);
  assert.equal(args.p_label, 'Parceiros');
  assert.match(String(args.p_hash), /^[A-Za-z0-9_-]{43}$/);
  assert.doesNotMatch(JSON.stringify(args), /VIP-2026/);

  const revoked = await app.inject({ method: 'DELETE', url: url + '/' + added.json().id, headers });
  assert.equal(revoked.statusCode, 204);
  assert.equal(calls.at(-1)?.name, 'events_revoke_promo_code');
  assert.equal(calls.at(-1)?.args.p_event_id, eventId);
});
