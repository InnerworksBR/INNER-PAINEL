import { useId, useState } from 'react';
import { eventsApi } from '../../../services/events-api';
import { ArticleAlert, ArticleConfirmation, articleCard, fieldClass, primaryButton, secondaryButton } from '../Artigos/ArticleUi';
import { eventsError, EventQueryStatus, useEventsQuery } from './eventsUi';

function codeName(code) {
  return [code.label, code.code_hint].filter(Boolean).join(' ');
}

export default function EventPromoCodes({ eventId }) {
  const codes = useEventsQuery(eventsApi.promoCodes, eventId, 'Não foi possível carregar os códigos promocionais.');
  const helpId = useId();
  const [code, setCode] = useState('');
  const [label, setLabel] = useState('');
  const [created, setCreated] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revocation, setRevocation] = useState(null);

  async function create(event) {
    event.preventDefault();
    if (busy || !codes.data) return;
    setBusy(true);
    setError('');
    setCreated(null);
    const value = code.trim();
    try {
      const saved = await eventsApi.createPromoCode(eventId, { code: value, label: label.trim() });
      codes.update(current => [saved, ...current]);
      setCreated({ id: saved.id, value });
      setCode('');
      setLabel('');
    } catch (cause) {
      setError(eventsError(cause, 'Não foi possível criar o código.'));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (revocation.busy) return;
    const selected = revocation.code;
    setRevocation({ code: selected, busy: true });
    try {
      await eventsApi.revokePromoCode(eventId, selected.id);
      codes.update(current => current.map(item => item.id === selected.id
        ? { ...item, revoked_at: new Date().toISOString() } : item));
      setCreated(current => current?.id === selected.id ? null : current);
      setRevocation(null);
    } catch (cause) {
      setRevocation({ code: selected, error: eventsError(cause, 'Não foi possível revogar o código.') });
    }
  }

  return (
    <section className={articleCard + ' space-y-4 p-4 sm:p-6'}>
      <h2 className="text-xl font-semibold text-slate-900">Códigos promocionais</h2>
      <EventQueryStatus query={codes} loading="Carregando códigos promocionais…" />
      <form onSubmit={create}>
        <fieldset disabled={busy || !codes.data} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-semibold text-slate-800">
              Novo código promocional
              <input className={fieldClass} value={code} onChange={event => setCode(event.target.value)}
                required minLength={4} maxLength={48} autoComplete="off" spellCheck={false} aria-describedby={helpId} />
            </label>
            <label className="block text-sm font-semibold text-slate-800">
              Nome de referência (opcional)
              <input className={fieldClass} value={label} onChange={event => setLabel(event.target.value)} maxLength={80} />
            </label>
          </div>
          <p id={helpId} className="text-sm text-slate-600">Use de 4 a 48 letras, números, hífens ou sublinhados.</p>
          <button type="submit" className={primaryButton}>{busy ? 'Criando…' : 'Criar código'}</button>
        </fieldset>
      </form>
      {created && <p role="status" className="break-words text-sm text-emerald-800">Copie o código criado para compartilhar. <strong>{created.value}</strong></p>}
      {error && <ArticleAlert>{error}</ArticleAlert>}
      {codes.data?.length === 0 && <p className="text-sm text-slate-600">Nenhum código cadastrado.</p>}
      {codes.data?.length > 0 && (
        <ul className="divide-y divide-slate-200 border-y border-slate-200">
          {codes.data.map(item => {
            const name = codeName(item);
            return (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0 text-sm">
                  <p className="break-words font-semibold text-slate-900">{name}</p>
                  <p className="text-slate-600">{item.revoked_at ? 'Revogado' : 'Ativo'}</p>
                </div>
                {!item.revoked_at && (
                  <button type="button" className={secondaryButton} disabled={busy} aria-label={'Revogar código ' + name}
                    onClick={() => setRevocation({ code: item })}>Revogar</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {revocation && (
        <ArticleConfirmation title="Revogar código" label="Confirmar revogação" danger {...revocation}
          onConfirm={revoke} onCancel={() => setRevocation(null)}>
          <p>O código <strong>{codeName(revocation.code)}</strong> deixará de aprovar novas inscrições.</p>
        </ArticleConfirmation>
      )}
    </section>
  );
}
