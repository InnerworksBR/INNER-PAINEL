import { useMemo, useRef, useState } from 'react';
import { Download, RefreshCw, Search } from 'lucide-react';
import { eventsApi } from '../../../services/events-api';
import { ArticleAlert, ArticleConfirmation, articleCard, fieldClass, primaryButton, secondaryButton } from '../Artigos/ArticleUi';
import { eventsError, EventQueryStatus, formatEventDate, useEventsQuery } from './eventsUi';

const statusLabels = {
  pending_email: 'Aguardando verificação',
  pending_review: 'Em análise',
  approved: 'Aprovada',
  rejected: 'Recusada',
};
const statusColors = {
  pending_email: 'bg-slate-100 text-slate-700',
  pending_review: 'bg-amber-50 text-amber-900',
  approved: 'bg-emerald-50 text-emerald-800',
  rejected: 'bg-red-50 text-red-800',
};
const mailType = { verification: 'Verificação', confirmation: 'Ingresso', reminder: 'Lembrete' };
const mailStatus = {
  pending: 'na fila', sending: 'em envio', sent: 'aceito pelo SMTP',
  failed: 'falhou', uncertain: 'resultado incerto', cancelled: 'cancelado',
};
const pageSize = 25;
const emptyFilters = { status: '', query: '', source: '', marketingOptIn: '' };

function sourceName(source) {
  return !source || source === '(direto)' ? 'Direto · sem origem identificada' : source;
}

function Summary({ summary }) {
  const totals = summary.data;
  return (
    <section className="space-y-4" aria-labelledby="event-metrics">
      <h2 id="event-metrics" className="text-lg font-semibold text-slate-900">Acompanhamento</h2>
      <EventQueryStatus query={summary} loading="Carregando totais…" />
      {totals && (
        <>
          <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {[
              ['Solicitações', totals.requests], ['Aprovações', totals.approved],
              ['Presenças', totals.present], ['Doações recebidas', totals.donations],
            ].map(([label, total]) => (
              <div className={articleCard + ' p-3 sm:p-4'} key={label}>
                <dt className="text-sm text-slate-600">{label}</dt>
                <dd className="text-2xl font-semibold tabular-nums text-slate-900">{total}</dd>
              </div>
            ))}
          </dl>
          <details className={articleCard + ' p-4'}>
            <summary className="cursor-pointer text-sm font-semibold text-slate-800">Resultados por canal</summary>
            {totals.bySource.length === 0 ? (
              <p className="mt-3 text-sm text-slate-600">Nenhuma origem registrada.</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr className="border-b border-slate-200 text-slate-600">
                    {['Origem', 'Solicitações', 'Aprovações', 'Presenças'].map(label => <th className="px-2 py-2" scope="col" key={label}>{label}</th>)}
                  </tr></thead>
                  <tbody>{totals.bySource.map(channel => (
                    <tr className="border-b border-slate-100" key={channel.source ?? ''}>
                      <th scope="row" className="break-words px-2 py-2 font-semibold text-slate-800">{sourceName(channel.source)}</th>
                      <td className="px-2 py-2 tabular-nums">{channel.requests}</td>
                      <td className="px-2 py-2 tabular-nums">{channel.approved}</td>
                      <td className="px-2 py-2 tabular-nums">{channel.present}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </details>
        </>
      )}
    </section>
  );
}

function Filters({ filters, sources, onChange, onSubmit }) {
  return (
    <form className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(13rem,1.5fr)_1fr_1fr_1fr_auto]" onSubmit={onSubmit}>
      <label className="text-sm font-semibold text-slate-700">
        Buscar inscrição
        <input className={fieldClass} value={filters.query} onChange={event => onChange('query', event.target.value)}
          placeholder="Nome ou e-mail" maxLength={160} />
      </label>
      <label className="text-sm font-semibold text-slate-700">
        Situação
        <select className={fieldClass} value={filters.status} onChange={event => onChange('status', event.target.value)}>
          <option value="">Todas</option>
          {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="text-sm font-semibold text-slate-700">
        Origem
        <select className={fieldClass} value={filters.source} onChange={event => onChange('source', event.target.value)}>
          <option value="">Todas</option>
          {sources.map(channel => <option key={channel.source} value={channel.source}>{sourceName(channel.source)}</option>)}
        </select>
      </label>
      <label className="text-sm font-semibold text-slate-700">
        Receber novidades
        <select className={fieldClass} value={filters.marketingOptIn} onChange={event => onChange('marketingOptIn', event.target.value)}>
          <option value="">Todas as respostas</option>
          <option value="true">Autorizou</option>
          <option value="false">Não autorizou</option>
        </select>
      </label>
      <button className={secondaryButton} type="submit"><Search size={16} aria-hidden="true" /> Aplicar filtros</button>
    </form>
  );
}

function RegistrationsTable({ items, busy, onDecide, onResend }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full min-w-[790px] text-left text-sm">
        <caption className="sr-only">Inscrições do evento</caption>
        <thead className="bg-slate-50 text-slate-700">
          <tr>{['Participante', 'Empresa e cargo', 'Origem', 'Situação', 'E-mails', 'Ações da inscrição'].map(label => (
            <th scope="col" className="px-3 py-2" key={label}>{label}</th>
          ))}</tr>
        </thead>
        <tbody>
          {items.map(item => {
            const deliveries = item.emailDeliveries ?? [];
            const lastTicket = deliveries.find(({ kind }) => kind === 'confirmation');
            const canDecide = item.status === 'pending_review';
            const canResend = item.status === 'approved' && ['failed', 'uncertain'].includes(lastTicket?.status);
            return (
              <tr className="border-t border-slate-200 align-top" key={item.id}>
                <th scope="row" className="min-w-44 whitespace-normal px-3 py-3 text-slate-900">
                  <p className="break-words font-semibold">{item.fullName}</p>
                  <p className="break-all font-normal text-slate-700">{item.email}</p>
                  <p className="font-normal text-slate-600">{item.phone}</p>
                  <p className="mt-1 text-xs font-normal text-slate-600">
                    {item.marketingOptIn ? 'Autorizou novidades' : 'Preferência de novidades: não autorizou'}
                  </p>
                </th>
                <td className="min-w-32 break-words px-3 py-3 text-slate-800">{item.company}<br /><span className="text-slate-600">{item.jobTitle}</span></td>
                <td className="max-w-40 break-words px-3 py-3 text-slate-700">
                  {sourceName(item.source)}
                  {(item.medium || item.campaign) && <p className="text-xs text-slate-600">{[item.medium, item.campaign].filter(Boolean).join(' · ')}</p>}
                </td>
                <td className="min-w-36 space-y-1 px-3 py-3">
                  <span className={'inline-flex rounded-full px-2 py-1 text-xs font-semibold ' + statusColors[item.status]}>{item.approvedAutomatically ? 'Aprovada via código' : statusLabels[item.status]}</span>
                  <p className="text-xs text-slate-600">Recebida em {formatEventDate(item.createdAt)}</p>
                  {item.verifiedAt && <p className="text-xs text-slate-600">E-mail verificado</p>}
                  {item.checkedInAt && <p className="text-xs font-semibold text-emerald-800">Presença em {formatEventDate(item.checkedInAt)}</p>}
                  {item.donationReceived && <p className="text-xs text-slate-600">Doação recebida</p>}
                </td>
                <td className="min-w-28 px-3 py-3 text-xs text-slate-700">
                  {deliveries.length ? (
                    <ul className="space-y-1">{deliveries.map((delivery, index) => (
                      <li key={delivery.kind + '-' + index}>
                        {(mailType[delivery.kind] || 'Envio') + ' · ' + (mailStatus[delivery.status] || delivery.status)}
                        {delivery.sentAt && <span className="block text-slate-600">{formatEventDate(delivery.sentAt)}</span>}
                      </li>
                    ))}</ul>
                  ) : '—'}
                </td>
                <td className="min-w-32 px-3 py-3">
                  {canDecide && (
                    <div className="flex flex-wrap gap-2">
                      <button className={primaryButton} type="button" disabled={busy} onClick={() => onDecide(item, 'approve')}>Aprovar</button>
                      <button className={secondaryButton} type="button" disabled={busy} onClick={() => onDecide(item, 'reject')}>Recusar</button>
                    </div>
                  )}
                  {canResend && (
                    <button type="button" className={secondaryButton} disabled={busy} onClick={() => onResend(item)}>Reenviar ingresso</button>
                  )}
                  {!canDecide && !canResend && (
                    <>
                      <span className="sr-only">Nenhuma ação disponível</span>
                      <span aria-hidden="true" className="text-slate-600">—</span>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function InscricoesEvento({ event, summary }) {
  const [filters, setFilters] = useState(emptyFilters);
  const [criteria, setCriteria] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({ error: '', notice: '' });
  const [confirmation, setConfirmation] = useState(null);
  const resendIds = useRef(new Map());
  const appliedFilters = useMemo(() =>
    Object.fromEntries(Object.entries(criteria).filter(([, value]) => value !== '')), [criteria],
  );
  const params = useMemo(() => ({ ...appliedFilters, page, pageSize }), [appliedFilters, page]);
  const query = useEventsQuery(eventsApi.registrations, event.id, 'Não foi possível carregar as inscrições.', params);
  const data = query.data;

  function applyFilters(submission) {
    submission.preventDefault();
    setCriteria({ ...filters, query: filters.query.trim() });
    setPage(1);
    setFeedback({ error: '', notice: '' });
  }

  async function decide(item, decision) {
    if (busy) return;
    setBusy(true);
    setFeedback({ error: '', notice: '' });
    try {
      const result = await eventsApi.decide(event.id, item.id, decision);
      if (criteria.status && criteria.status !== result.status) {
        setPage(1);
        query.reload();
      } else {
        query.update(previous => ({
          ...previous,
          registrations: previous.registrations.map(row => row.id === item.id ? { ...row, status: result.status } : row),
        }));
      }
      summary.reload();
      setConfirmation(null);
      setFeedback({ error: '', notice: result.status === 'approved' ? 'Inscrição aprovada. O ingresso foi incluído na fila de envio.' : 'Inscrição recusada.' });
    } catch (error) {
      setFeedback({ error: eventsError(error, 'Não foi possível concluir a análise.'), notice: '' });
    } finally {
      setBusy(false);
    }
  }

  async function resend(item) {
    if (busy) return;
    setBusy(true);
    setFeedback({ error: '', notice: '' });
    try {
      const requestId = resendIds.current.get(item.id) || crypto.randomUUID();
      resendIds.current.set(item.id, requestId);
      await eventsApi.resend(event.id, item.id, requestId);
      resendIds.current.delete(item.id);
      setConfirmation(null);
      query.reload();
      setFeedback({ error: '', notice: 'Ingresso incluído na fila de reenvio.' });
    } catch (error) {
      setFeedback({ error: eventsError(error, 'Não foi possível reenviar o ingresso.'), notice: '' });
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    if (busy) return;
    setBusy(true);
    setFeedback({ error: '', notice: '' });
    try {
      const csv = await eventsApi.exportRegistrations(event.id, appliedFilters);
      const objectUrl = URL.createObjectURL(csv);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = event.slug + '-inscricoes.csv';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(URL.revokeObjectURL.bind(URL, objectUrl), 1000);
    } catch (error) {
      setFeedback({ error: eventsError(error, 'Não foi possível exportar as inscrições.'), notice: '' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <Summary summary={summary} />
      <section className={articleCard + ' space-y-4 p-4 sm:p-5'} aria-labelledby="event-registrations">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900" id="event-registrations">Solicitações de inscrição</h2>
          <div className="flex flex-wrap gap-2">
            <button className={secondaryButton} type="button" disabled={busy || query.loading} onClick={() => { query.reload(); summary.reload(); }}>
              <RefreshCw size={16} aria-hidden="true" /> Atualizar
            </button>
            <button className={secondaryButton} type="button" disabled={busy} onClick={download}>
              <Download size={16} aria-hidden="true" /> Exportar CSV
            </button>
          </div>
        </header>
        <Filters filters={filters} sources={summary.data?.bySource ?? []} onSubmit={applyFilters}
          onChange={(key, value) => setFilters(previous => ({ ...previous, [key]: value }))} />
        {feedback.error && !confirmation && <ArticleAlert>{feedback.error}</ArticleAlert>}
        {feedback.notice && <p role="status" className="text-sm font-semibold text-emerald-800">{feedback.notice}</p>}
        <EventQueryStatus query={query} loading="Carregando inscrições…" />
        {data?.registrations.length === 0 && <p className="text-sm text-slate-600">Nenhuma inscrição encontrada.</p>}
        {data?.registrations.length > 0 && (
          <RegistrationsTable items={data.registrations} busy={busy}
            onDecide={(item, decision) => decision === 'approve' ? decide(item, decision) : setConfirmation({ item, decision })}
            onResend={item => setConfirmation({ item, decision: 'resend' })} />
        )}
        {data && data.total > data.pageSize && (
          <div aria-label="Paginação das inscrições" className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-600">Página {data.page} de {Math.ceil(data.total / data.pageSize)} · {data.total} inscrições</p>
            <div className="flex gap-2">
              <button className={secondaryButton} type="button" disabled={page <= 1 || busy} onClick={() => setPage(value => value - 1)}>Anterior</button>
              <button className={secondaryButton} type="button" disabled={page * data.pageSize >= data.total || busy} onClick={() => setPage(value => value + 1)}>Próxima</button>
            </div>
          </div>
        )}
      </section>
      {confirmation && (
        <ArticleConfirmation busy={busy} danger={confirmation.decision === 'reject'} error={feedback.error}
          title={confirmation.decision === 'reject' ? 'Recusar inscrição' : 'Reenviar ingresso'}
          label={confirmation.decision === 'reject' ? 'Confirmar recusa' : 'Confirmar reenvio'}
          onConfirm={() => confirmation.decision === 'reject' ? decide(confirmation.item, 'reject') : resend(confirmation.item)}
          onCancel={() => { setConfirmation(null); setFeedback({ error: '', notice: '' }); }}>
          {confirmation.decision === 'reject'
            ? 'Confirmar a recusa da solicitação de ' + confirmation.item.fullName + '?'
            : 'Enviar novamente o ingresso de ' + confirmation.item.fullName + ' para ' + confirmation.item.email + '?'}
        </ArticleConfirmation>
      )}
    </div>
  );
}
