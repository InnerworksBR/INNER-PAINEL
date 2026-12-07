import { useState } from 'react';
import { ArrowLeft, CalendarDays, ExternalLink, Mail, Plus, QrCode, Trash2 } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { EVENTS_ADMIN_PATH, EVENTS_EMAIL_PATH, eventsApi } from '../../../services/events-api';
import { ArticleConfirmation, ArticleStatus, articleCard, dangerButton, primaryButton, secondaryButton } from '../Artigos/ArticleUi';
import EventoForm from './EventoForm';
import InscricoesEvento from './InscricoesEvento';
import { eventsError, EventQueryStatus, formatEventDate, useEventsQuery } from './eventsUi';

export function EventsAdmin() {
  const list = useEventsQuery(eventsApi.list, undefined, 'Não foi possível carregar os eventos.');
  const { state } = useLocation();
  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="flex items-center gap-3 text-2xl font-bold text-slate-900">
          <CalendarDays className="text-blue-700" aria-hidden="true" /> Eventos
        </h1>
        <div className="flex flex-wrap gap-2">
          <Link className={secondaryButton} to={EVENTS_EMAIL_PATH}><Mail size={16} aria-hidden="true" /> Configurações de e-mail</Link>
          <Link className={primaryButton} to={EVENTS_ADMIN_PATH + '/novo'}><Plus size={18} aria-hidden="true" /> Novo evento</Link>
        </div>
      </header>
      {state?.eventDeleted && <p role="status" className="text-sm font-medium text-emerald-800">Evento excluído.</p>}
      <EventQueryStatus query={list} loading="Carregando eventos…" />
      {list.data?.length === 0 && <p className={articleCard + ' p-5 text-sm text-slate-600'}>Nenhum evento cadastrado.</p>}
      {list.data?.length > 0 && (
        <ul className="grid gap-3 lg:grid-cols-2" aria-label="Eventos cadastrados">
          {list.data.map(event => (
            <li className={articleCard + ' flex min-w-0 flex-wrap items-start justify-between gap-3 p-4 sm:p-5'} key={event.id}>
              <div className="min-w-0 space-y-1">
                <h2 className="break-words text-lg font-semibold text-slate-900">
                  <Link className="hover:text-blue-700 hover:underline" to={EVENTS_ADMIN_PATH + '/' + event.id}>{event.title}</Link>
                </h2>
                <p className="break-words text-sm text-slate-600">
                  {event.startsAt ? formatEventDate(event.startsAt) : 'Data a definir'}{event.venueName && ' · ' + event.venueName}
                </p>
              </div>
              <ArticleStatus status={event.status} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EventEditor({ initialEvent = null }) {
  const [event, setEvent] = useState(initialEvent);
  const [section, setSection] = useState(initialEvent?.status === 'published' ? 'registrations' : 'details');
  const [action, setAction] = useState({ busy: false, error: '', notice: '' });
  const [deletion, setDeletion] = useState(null);
  const navigate = useNavigate();

  async function save(payload, publish) {
    if (action.busy || deletion) return;
    setAction({ busy: true, error: '', notice: '' });
    try {
      let saved = event ? await eventsApi.update(event.id, payload) : await eventsApi.create(payload);
      setEvent(saved);
      if (publish) saved = await eventsApi.publish(saved.id);
      setEvent(saved);
      setAction({ busy: false, error: '', notice: publish ? 'Evento publicado.' : 'Evento salvo.' });
      if (!initialEvent) {
        navigate(EVENTS_ADMIN_PATH + '/' + saved.id, { replace: true });
      }
    } catch (error) {
      setAction({ busy: false, error: eventsError(error, publish ? 'Não foi possível publicar o evento.' : 'Não foi possível salvar o evento.'), notice: '' });
    }
  }

  async function remove() {
    if (!event || !deletion || deletion.busy) return;
    setDeletion({ busy: true, error: '' });
    try {
      await eventsApi.remove(event.id);
      navigate(EVENTS_ADMIN_PATH, { replace: true, state: { eventDeleted: true } });
    } catch (error) {
      setDeletion({ busy: false, error: eventsError(error, 'Não foi possível excluir o evento.') });
    }
  }

  const published = event?.status === 'published';
  return (
    <section className="space-y-5">
      <Link className="inline-flex items-center gap-2 text-sm font-semibold text-blue-800 hover:underline" to={EVENTS_ADMIN_PATH}>
        <ArrowLeft size={16} aria-hidden="true" /> Eventos
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="break-words text-2xl font-bold text-slate-900">{event?.title || 'Novo evento'}</h1>
          {event && <ArticleStatus status={event.status} />}
        </div>
        {event && (
          <div className="flex flex-wrap gap-2">
            {published && (
              <>
                {event.publicUrl && (
                  <a href={event.publicUrl} target="_blank" rel="noopener noreferrer" className={secondaryButton}>
                    <ExternalLink size={16} aria-hidden="true" /> Abrir página pública
                  </a>
                )}
                <Link to={EVENTS_ADMIN_PATH + '/' + event.id + '/check-in'} className={primaryButton}>
                  <QrCode size={18} aria-hidden="true" /> Recepção
                </Link>
              </>
            )}
            <button type="button" className={dangerButton} disabled={action.busy} onClick={() => setDeletion({ busy: false, error: '' })}>
              <Trash2 size={16} aria-hidden="true" /> Excluir evento
            </button>
          </div>
        )}
      </header>
      {published ? (
        <PublishedEvent event={event} section={section} onSectionChange={setSection} action={action} onSave={save} />
      ) : (
        <EventoForm event={event} {...action} onSubmit={save} />
      )}
      {deletion && (
        <ArticleConfirmation title="Excluir evento" label="Confirmar exclusão" danger {...deletion}
          onConfirm={remove} onCancel={() => setDeletion(null)}>
          <p><strong>{event.title}</strong> será excluído permanentemente.</p>
          {published && (
            <p className="mt-2">A página pública sairá do ar, os ingressos ficarão indisponíveis e as inscrições e registros de entrada serão apagados.</p>
          )}
        </ArticleConfirmation>
      )}
    </section>
  );
}

function PublishedEvent({ event, section, onSectionChange, action, onSave }) {
  const summary = useEventsQuery(eventsApi.summary, event.id, 'Não foi possível carregar os totais de inscrições.');
  return (
    <>
      <nav aria-label="Seções do evento" className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button type="button" className={section === 'details' ? primaryButton : secondaryButton}
          aria-pressed={section === 'details'} onClick={() => onSectionChange('details')}>Configuração</button>
        <button type="button" className={section === 'registrations' ? primaryButton : secondaryButton}
          aria-pressed={section === 'registrations'} onClick={() => onSectionChange('registrations')}>Inscrições</button>
      </nav>
      {section === 'details' ? (
        <EventoForm event={event} {...action} donationLocked={Boolean(summary.data?.approved)} onSubmit={onSave} />
      ) : (
        <InscricoesEvento event={event} summary={summary} />
      )}
    </>
  );
}

function LoadedEvent({ eventId }) {
  const query = useEventsQuery(eventsApi.get, eventId, 'Não foi possível carregar o evento.');
  if (query.data) return <EventEditor initialEvent={query.data} />;
  return (
    <div className="space-y-4">
      <Link to={EVENTS_ADMIN_PATH} className={secondaryButton}><ArrowLeft size={16} aria-hidden="true" /> Eventos</Link>
      <EventQueryStatus query={query} loading="Carregando evento…" />
    </div>
  );
}

export function EventDetail() {
  const { eventId } = useParams();
  if (eventId === 'novo') return <EventEditor key="novo" />;
  return <LoadedEvent eventId={eventId} key={eventId} />;
}
