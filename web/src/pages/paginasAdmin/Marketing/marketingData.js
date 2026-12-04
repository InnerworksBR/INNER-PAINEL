import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../../services/api';

export const MARKETING_PATH = '/admin/marketing';
export { SAO_PAULO, formatSaoPauloDate as formatMarketingDate, toSaoPauloTimestamp } from '../../../utils/sao-paulo-time';

export const contactStatuses = {
  not_subscribed: 'Não inscrito',
  pending: 'Pendente',
  subscribed: 'Inscrito',
  unsubscribed: 'Descadastrado',
  suppressed: 'Bloqueado',
};

export const campaignStatuses = {
  draft: 'Rascunho',
  scheduled: 'Agendada',
  sending: 'Em envio',
  paused: 'Pausada',
  completed: 'Concluída',
};

function errorMessage(error, fallback) {
  const message = error.response?.data?.error;
  return typeof message === 'string' && message.trim() ? message : fallback;
}

export function useMarketingQuery(path, fallback, params) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const request = useMemo(() => ({ path, params, attempt }), [path, params, attempt]);
  const current = result?.request === request ? result : null;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.get(MARKETING_PATH + request.path, { signal, params: request.params }).then(({ data }) => {
      if (!signal.aborted) setResult({ request, data });
    }).catch(error => {
      if (!signal.aborted) setResult({ request, error: errorMessage(error, fallback) });
    });
    return () => controller.abort();
  }, [request, fallback]);

  return {
    data: current?.data,
    error: current?.error,
    loading: current === null,
    reload() {
      setAttempt(value => value + 1);
    },
    replace(collection, item) {
      setResult(previous => {
        if (!previous?.data || previous.request !== request) return previous;
        const items = previous.data[collection];
        const existing = items.find(candidate => candidate.id === item.id);
        if (existing && existing.version > item.version) return previous;
        const updated = existing
          ? items.map(candidate => candidate.id === item.id ? item : candidate)
          : [item, ...items];
        return { ...previous, data: { ...previous.data, [collection]: updated } };
      });
    },
  };
}

const emptyAction = { pending: false, error: '', notice: '', conflict: false };

export function useMarketingAction() {
  const active = useRef(false);
  const [state, setState] = useState(emptyAction);

  async function run(operation, fallback) {
    if (active.current || state.conflict) return;
    active.current = true;
    setState({ ...emptyAction, pending: true });
    try {
      const notice = await operation();
      setState({ ...emptyAction, notice });
    } catch (error) {
      const conflict = error.response?.status === 409;
      setState({
        ...emptyAction,
        conflict,
        error: conflict
          ? 'Os dados mudaram. Recarregue e confira os dados atualizados antes de continuar.'
          : errorMessage(error, fallback),
      });
    } finally {
      active.current = false;
    }
  }

  return { ...state, run, clear: () => setState(emptyAction) };
}
