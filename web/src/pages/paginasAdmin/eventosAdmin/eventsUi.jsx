import { useEffect, useMemo, useState } from 'react';
import { ArticleAlert, secondaryButton } from '../Artigos/ArticleUi';

export { formatSaoPauloDate as formatEventDate } from '../../../utils/sao-paulo-time';
const quantityDisplay = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });

export function formatDonation({ amount, unit }) {
  const quantity = quantityDisplay.format(Number(amount));
  const label = unit === 'kg' ? 'kg' : Number(amount) === 1 ? 'item' : 'itens';
  return quantity + ' ' + label + ' de alimentos não perecíveis, exceto sal e açúcar';
}

export function eventsError(error, fallback) {
  const message = error.response?.data?.error;
  return typeof message === 'string' && message.trim() ? message : fallback;
}

export function useEventsQuery(load, id, fallback, params) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const query = useMemo(() => ({ id, params, attempt }), [id, params, attempt]);
  const current = result?.query === query ? result : null;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    load(query.id, { signal, params: query.params }).then(data => {
      if (!signal.aborted) setResult({ query, data });
    }).catch(error => {
      if (!signal.aborted) setResult({ query, error: eventsError(error, fallback) });
    });
    return () => controller.abort();
  }, [load, query, fallback]);

  return {
    data: current?.data, error: current?.error, loading: current === null,
    reload: () => setAttempt(value => value + 1),
    update: update => setResult(previous =>
      previous?.query === query && previous?.data ? { ...previous, data: update(previous.data) } : previous,
    ),
  };
}

export function EventQueryStatus({ query, loading = 'Carregando…' }) {
  if (query.loading) return <p role="status" className="text-sm text-slate-600">{loading}</p>;
  if (!query.error) return null;
  return (
    <div className="space-y-3">
      <ArticleAlert>{query.error}</ArticleAlert>
      <button type="button" className={secondaryButton} onClick={query.reload}>Tentar novamente</button>
    </div>
  );
}
