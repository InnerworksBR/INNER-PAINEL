import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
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
