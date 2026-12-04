import { useRef, useState } from 'react';
import { ArrowLeft, Camera, CheckCircle2, Search, X } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { EVENTS_ADMIN_PATH, eventsApi } from '../../../services/events-api';
import { ArticleAlert, articleCard, fieldClass, primaryButton, secondaryButton } from '../Artigos/ArticleUi';
import EventQrScanner from './EventQrScanner';
import { eventsError, EventQueryStatus, formatDonation, formatEventDate, useEventsQuery } from './eventsUi';

function Reception({ eventId }) {
  const eventQuery = useEventsQuery(eventsApi.get, eventId, 'Não foi possível carregar o evento.');
  const [query, setQuery] = useState('');
  const [lookupResult, setLookupResult] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [donationReceived, setDonationReceived] = useState(false);
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const activeOperation = useRef(false);
  const event = eventQuery.data;
  const participants = lookupResult?.participants ?? [];
  const selected = participants.find(candidate => candidate.id === selectedId);
  const requiredDonation = lookupResult ? lookupResult.donation : event?.donation;

  function select(participantId) {
    setSelectedId(participantId);
    setDonationReceived(false);
    setError('');
    setNotice('');
  }

  async function lookup(credentials) {
    if (activeOperation.current) return;
    activeOperation.current = true;
    setBusy(true);
    setCamera(false);
    setLookupResult(null);
    select('');
    try {
      const result = await eventsApi.lookup(eventId, credentials);
      setLookupResult(result);
      if (result.participants.length === 1) setSelectedId(result.participants[0].id);
    } catch (exception) {
      setError(eventsError(exception, 'Não foi possível consultar o ingresso. Use a busca por nome ou e-mail.'));
    } finally {
      activeOperation.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (activeOperation.current || !selected || selected.checkedInAt || (requiredDonation && !donationReceived)) return;
    activeOperation.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const id = selected.id;
    try {
      const result = await eventsApi.checkIn(eventId, id, Boolean(requiredDonation && donationReceived));
      setLookupResult(previous => ({
        ...previous,
        participants: previous.participants.map(person => person.id === id ? {
          ...person, checkedInAt: result.checkedInAt, donationReceived: result.donationReceived,
        } : person),
      }));
      setNotice((result.outcome === 'already_checked_in' ? 'Entrada já registrada' : 'Entrada confirmada') + ' em ' + formatEventDate(result.checkedInAt) + '.');
    } catch (exception) {
      setError(eventsError(exception, 'Não foi possível confirmar a entrada. Tente novamente.'));
    } finally {
      activeOperation.current = false;
      setBusy(false);
    }
  }

  function openCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError('Câmera indisponível neste navegador. Use a busca por nome ou e-mail.');
      return;
    }
    setLookupResult(null);
    select('');
    setCamera(true);
  }

  return (
    <section className="mx-auto max-w-3xl space-y-5">
      <Link className="inline-flex items-center gap-2 text-sm font-semibold text-blue-800 hover:underline"
        to={EVENTS_ADMIN_PATH + '/' + eventId}><ArrowLeft size={16} aria-hidden="true" /> Voltar ao evento</Link>
      <header>
        <h1 className="text-2xl font-bold text-slate-900">Recepção</h1>
        {event && <p className="mt-1 break-words text-slate-700">{event.title}</p>}
      </header>
      <EventQueryStatus query={eventQuery} loading="Carregando a recepção…" />
      {event?.status === 'draft' && <ArticleAlert>Publique o evento para usar a recepção.</ArticleAlert>}
      {event?.status === 'published' && (
        <>
          <section className={articleCard + ' space-y-4 p-4 sm:p-5'} aria-labelledby="event-reception-lookup">
            <h2 id="event-reception-lookup" className="text-lg font-semibold text-slate-900">Encontrar ingresso</h2>
            {requiredDonation && (
              <p className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950">
                <strong>Doação na entrada</strong><br />{formatDonation(requiredDonation)} por pessoa.
              </p>
            )}
            {camera ? (
              <div className="space-y-3">
                <EventQrScanner
                  onScan={qrToken => lookup({ qrToken })}
                  onUnavailable={() => {
                    setCamera(false);
                    setError('Não foi possível abrir a câmera. Verifique a permissão do navegador ou use a busca abaixo.');
                  }} />
                <button type="button" className={secondaryButton} onClick={() => setCamera(false)}>
                  <X size={16} aria-hidden="true" /> Fechar câmera
                </button>
              </div>
            ) : (
              <button type="button" className={primaryButton + ' w-full sm:w-auto'} disabled={busy} onClick={openCamera}>
                <Camera size={18} aria-hidden="true" /> Ler QR Code
              </button>
            )}
            <form className="flex flex-wrap items-end gap-2" onSubmit={submission => {
              submission.preventDefault();
              const value = query.trim();
              if (value) lookup({ query: value });
            }}>
              <label className="min-w-48 flex-1 text-sm font-semibold text-slate-800">
                Nome ou e-mail
                <input className={fieldClass} type="search" required minLength={2} maxLength={254} autoComplete="off"
                  value={query} onChange={input => setQuery(input.target.value)} />
              </label>
              <button className={secondaryButton + ' w-full sm:w-auto'} type="submit" disabled={busy}>
                <Search size={16} aria-hidden="true" /> Buscar participante
              </button>
            </form>
            {busy && <p role="status" className="text-sm text-slate-600">Processando…</p>}
            {error && <ArticleAlert>{error}</ArticleAlert>}
            {lookupResult && participants.length === 0 && <p role="status" className="text-sm text-slate-700">Nenhum participante aprovado encontrado.</p>}
            {participants.length > 1 && (
              <>
                <p className="text-sm text-slate-700">Escolha o participante. Se houver nomes iguais, pesquise pelo e-mail.</p>
                <ul className="space-y-2" aria-label="Participantes encontrados">
                  {participants.map(participant => (
                    <li key={participant.id}>
                      <button className={secondaryButton + ' w-full flex-wrap justify-start text-left'}
                        aria-pressed={selectedId === participant.id} type="button" disabled={busy} onClick={() => select(participant.id)}>
                        <span className="break-words">{participant.fullName}</span>
                        <span className="text-slate-600">· {participant.company}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          {selected && (
            <section className={articleCard + ' space-y-3 p-4 sm:p-5'} aria-labelledby="reception-participant">
              <h2 id="reception-participant" className="break-words text-lg font-semibold text-slate-900">{selected.fullName}</h2>
              <p className="break-words text-sm text-slate-600">{selected.company}</p>
              {selected.checkedInAt ? (
                <p role="status" className="flex items-center gap-2 font-semibold text-emerald-800">
                  <CheckCircle2 size={19} aria-hidden="true" />
                  {notice || 'Entrada já registrada em ' + formatEventDate(selected.checkedInAt) + '.'}
                </p>
              ) : (
                <>
                  {requiredDonation && (
                    <label className="flex min-h-10 items-center gap-2 font-semibold text-slate-800">
                      <input type="checkbox" className="size-5 accent-blue-700" checked={donationReceived}
                        disabled={busy} onChange={input => setDonationReceived(input.target.checked)} />
                      Doação recebida
                    </label>
                  )}
                  <button type="button" className={primaryButton + ' w-full sm:w-auto'} onClick={confirm}
                    disabled={busy || Boolean(requiredDonation && !donationReceived)}>Confirmar entrada</button>
                </>
              )}
              {selected.checkedInAt && selected.donationReceived && <p className="text-sm text-slate-600">Doação recebida</p>}
            </section>
          )}
        </>
      )}
    </section>
  );
}

export default function CheckInEvento() {
  const { eventId } = useParams();
  return <Reception key={eventId} eventId={eventId} />;
}
