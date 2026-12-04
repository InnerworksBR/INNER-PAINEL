import nodemailer from 'nodemailer';
import type { SupabaseClient } from '@supabase/supabase-js';
import { eventDonation, eventTimezone, formatEventDonation, type EventRow } from './events-service';
import { marketingConfig } from './site-marketing';
import { microsoftSmtpMail } from './site-marketing-microsoft';

export type EventEmailKind = 'verification' | 'confirmation' | 'reminder';
const escape = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
const when = new Intl.DateTimeFormat('pt-BR', { timeZone: eventTimezone, dateStyle: 'full', timeStyle: 'short' });

export function buildEventEmail(kind: EventEmailKind, event: EventRow, name: string, link: string) {
  const title = event.title.replace(/[\r\n]+/g, ' ');
  const subject = kind === 'verification' ? 'Verifique seu e-mail — ' + title
    : kind === 'confirmation' ? 'Seu ingresso — ' + title : 'Lembrete do evento — ' + title;
  const intro = kind === 'verification'
    ? 'Confirme seu e-mail corporativo para que a equipe possa analisar sua solicitação de inscrição.'
    : kind === 'confirmation' ? 'Sua inscrição foi aprovada. Apresente o QR Code do ingresso na entrada.'
      : 'O evento acontece amanhã. Confira a programação e tenha o ingresso à mão na chegada.';
  const action = kind === 'verification' ? 'Verificar e-mail corporativo' : 'Abrir meu ingresso';
  const donation = eventDonation(event);
  const details = kind === 'verification' ? [] : [
    [event.starts_at ? when.format(new Date(event.starts_at)) : '', event.venue_name, event.venue_address].filter(Boolean).join(' · '),
    ...(event.program ?? []).map(item => item.time + ' · ' + item.title),
    ...(donation ? ['Leve ' + formatEventDonation(donation) + ' de alimentos não perecíveis, exceto sal e açúcar, para entrega na entrada.'] : []),
  ].filter(Boolean);
  const greeting = 'Olá, ' + name.trim().split(/\s+/)[0] + '.';
  const text = [greeting, intro, ...details, action + ' ' + link].join('\n\n');
  const qr = kind === 'verification' ? '' : '<p><img src="cid:event-ticket" width="240" height="240" alt="QR Code do ingresso"></p>';
  const html = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><body style="font-family:Arial,sans-serif;color:#18342d">' +
    '<h1>' + escape(title) + '</h1><p>' + escape(greeting) + '</p><p>' + escape(intro) + '</p>' +
    details.map(item => '<p>' + escape(item) + '</p>').join('') +
    '<p><a href="' + escape(link) + '">' + action + '</a></p>' + qr + '</body></html>';
  return { subject, text, html };
}

export function classifyEventSmtpError(error: unknown, attempts: number): 'pending' | 'failed' | 'uncertain' {
  const status = Number((error as { responseCode?: unknown } | null)?.responseCode);
  if (status >= 500 && status < 600) return 'failed';
  if (status >= 400 && status < 500) return attempts >= 6 ? 'failed' : 'pending';
  return 'uncertain';
}

export function eventSmtpSettings() {
  const { SMTP_HOST: host, SMTP_PORT, SMTP_USER: user, SMTP_PASSWORD: pass, SMTP_FROM: from } = process.env;
  const port = Number(SMTP_PORT ?? 587);
  if (!host || !user || !pass || !from || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { from, options: {
    host, port, auth: { user, pass }, secure: port === 465, requireTLS: port !== 465,
    connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 40_000,
  } };
}

export function configuredEventMailer() {
  const settings = eventSmtpSettings();
  return settings ? { from: settings.from, transport: nodemailer.createTransport(settings.options) } : null;
}

export function eventsMicrosoftMail(db: SupabaseClient, env = process.env) {
  const tokenSecret = env.EVENTS_TOKEN_SECRET;
  if (!tokenSecret || tokenSecret.length < 32 || /\s/.test(tokenSecret)) return null;
  return microsoftSmtpMail(db, 'eventos', marketingConfig(env).panelOrigin, tokenSecret, env);
}

export async function eventMailStatus(microsoft: ReturnType<typeof eventsMicrosoftMail>) {
  if (microsoft) return { ...await microsoft.status(), mode: 'microsoft' as const };
  const smtp = eventSmtpSettings();
  return { configured: false, connected: false, mailbox: smtp?.from ?? null, username: null, mode: smtp ? 'smtp' : 'none' };
}
