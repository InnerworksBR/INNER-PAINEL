import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { EVENTS_ADMIN_PATH, EVENTS_EMAIL_PATH, eventsApi } from '../../../services/events-api';
import { ArticleAlert, articleCard, primaryButton, secondaryButton } from '../Artigos/ArticleUi';
import { eventsError, EventQueryStatus, useEventsQuery } from './eventsUi';

const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const connectionError = 'Não foi possível conectar a caixa da Microsoft.';

export default function EventEmailSettings() {
  const { search } = useLocation();
  const navigate = useNavigate();
  const { reload, ...settings } = useEventsQuery(eventsApi.emailSettings, undefined, 'Não foi possível carregar a conexão de e-mail.');
  const callback = useRef(null);
  const [action, setAction] = useState({ pending: false, error: '' });
  const [address, setAddress] = useState(null);
  const [loginAddress, setLoginAddress] = useState(null);
  const run = useCallback(async (operation, fallback) => {
    setAction({ pending: true, error: '' });
    try {
      await operation();
      setAction({ pending: false, error: '' });
    } catch (error) {
      setAction({ pending: false, error: eventsError(error, fallback) });
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(search);
    if ((!params.has('code') && !params.has('error')) || callback.current === search) return;
    callback.current = search;
    navigate(EVENTS_EMAIL_PATH, { replace: true });
    void Promise.resolve().then(() => run(async () => {
      const code = params.get('code');
      const state = params.get('state');
      if (!code || !state) throw new Error(connectionError);
      await eventsApi.finishEmail(code, state);
      reload();
    }, connectionError));
  }, [search, navigate, run, reload]);

  const connection = settings.data;
  const mailbox = address ?? connection?.mailbox ?? '';
  const username = loginAddress ?? connection?.username ?? '';

  function connect(event) {
    event.preventDefault();
    void run(async () => {
      const result = await eventsApi.connectEmail(mailbox.trim(), username.trim() || mailbox.trim());
      window.location.assign(result.authorizationUrl);
    }, connectionError);
  }

  function disconnect() {
    void run(async () => {
      await eventsApi.disconnectEmail();
      setAddress(null);
      setLoginAddress(null);
      reload();
    }, 'Não foi possível desconectar a caixa da Microsoft.');
  }

  return (
    <section className="space-y-4">
      <Link className={secondaryButton} to={EVENTS_ADMIN_PATH}><ArrowLeft size={16} aria-hidden="true" /> Eventos</Link>
      <div className={articleCard + ' max-w-2xl space-y-4 p-5'}>
        <h1 className="text-xl font-bold text-slate-900">Configurações de e-mail</h1>
        <p className="text-sm text-slate-700">Esta caixa envia a verificação da inscrição, o ingresso por QR Code e o lembrete do evento.</p>
        <EventQueryStatus query={{ ...settings, reload }} loading="Carregando a conexão de e-mail…" />
        {connection?.mode === 'smtp' && (
          <p className="break-all text-sm text-slate-700">Remetente SMTP configurado no servidor <strong>{connection.mailbox}</strong></p>
        )}
        {connection?.mode === 'none' && (
          <p className="text-sm text-slate-700">Cadastre o aplicativo Microsoft Entra para liberar a conexão.</p>
        )}
        {connection?.connected && (
          <div className="space-y-3">
            <p className="break-all text-sm text-slate-700">Caixa Microsoft conectada <strong>{connection.mailbox}</strong></p>
            {connection.username && connection.username !== connection.mailbox && (
              <p className="break-all text-sm text-slate-700">Conta usada para entrar na Microsoft <strong>{connection.username}</strong></p>
            )}
            <button type="button" className={secondaryButton} disabled={action.pending} onClick={disconnect}>
              Desconectar Microsoft
            </button>
          </div>
        )}
        {connection?.configured && !connection.connected && (
          <form className="space-y-3" onSubmit={connect}>
            {connection.mailbox && (
              <p className="text-sm text-slate-700">A autorização expirou ou foi revogada. Reconecte a caixa para retomar os envios.</p>
            )}
            <label className="block space-y-1 text-sm font-semibold text-slate-700">
              <span>E-mail da caixa remetente</span>
              <input type="email" required autoComplete="email" maxLength={254} value={mailbox}
                onChange={event => setAddress(event.target.value)} className={inputClass} />
            </label>
            <label className="block space-y-1 text-sm font-semibold text-slate-700">
              <span>Conta Microsoft para autenticação (opcional)</span>
              <input type="email" autoComplete="username" maxLength={254} value={username}
                onChange={event => setLoginAddress(event.target.value)} className={inputClass} />
            </label>
            <p className="text-sm text-slate-600">Para uma caixa compartilhada, informe a conta que tem permissão para enviar por ela.</p>
            <button type="submit" className={primaryButton} disabled={action.pending}>
              {connection.mailbox ? 'Reconectar Microsoft' : 'Conectar Microsoft'}
            </button>
          </form>
        )}
        {action.pending && <p role="status" className="text-sm text-slate-600">Processando conexão…</p>}
        {action.error && <ArticleAlert>{action.error}</ArticleAlert>}
      </div>
    </section>
  );
}
