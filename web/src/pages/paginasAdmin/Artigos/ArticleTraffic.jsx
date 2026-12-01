import { BarChart3 } from 'lucide-react';
import { articleCard, secondaryButton } from './ArticleUi';

const numbers = new Intl.NumberFormat('pt-BR');
const calendar = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });

function DailyViews({ daily }) {
  const maximum = Math.max(...daily.map(day => day.views));
  if (!maximum) return <p className="text-sm text-slate-600">Nenhuma visualização registrada no período.</p>;

  return (
    <figure className="min-w-0 space-y-2">
      <figcaption className="text-xs font-semibold text-slate-700">Visualizações por dia (UTC)</figcaption>
      <ul className="flex h-24 items-end gap-px border-b border-slate-200 sm:gap-1">
        {daily.map(({ date, views }) => {
          const label = calendar.format(new Date(date)) + ' · ' + numbers.format(views) + (views === 1 ? ' visualização' : ' visualizações');
          return (
            <li key={date} className="flex h-full min-w-0 flex-1 items-end" title={label}>
              <span className="sr-only">{label}</span>
              <span
                aria-hidden="true"
                className="w-full rounded-t bg-blue-600"
                style={{ height: views ? Math.max(2, views / maximum * 100) + '%' : '0' }}
              />
            </li>
          );
        })}
      </ul>
      <div aria-hidden="true" className="flex justify-between text-xs text-slate-600">
        <span>{calendar.format(new Date(daily[0].date))}</span>
        {daily.length > 1 && <span>{calendar.format(new Date(daily.at(-1).date))}</span>}
      </div>
    </figure>
  );
}

export function ArticleTraffic({ days, onDaysChange, traffic, onRetry }) {
  return (
    <section className={`${articleCard} space-y-4 p-4 sm:p-5`} aria-labelledby="article-traffic-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="article-traffic-heading" className="flex items-center gap-2 text-lg font-bold text-slate-900">
          <BarChart3 size={20} className="text-blue-700" aria-hidden="true" /> Tráfego dos artigos
        </h2>
        {traffic?.status !== 'unconfigured' && (
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
            Período
            <select
              className="min-h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
              value={days}
              onChange={event => onDaysChange(Number(event.target.value))}
            >
              <option value="7">Últimos 7 dias</option>
              <option value="30">Últimos 30 dias</option>
            </select>
          </label>
        )}
      </div>
      {!traffic && <p role="status" className="text-sm text-slate-600">Carregando tráfego…</p>}
      {traffic?.status === 'unconfigured' && (
        <p className="text-sm text-slate-600">O Vercel Web Analytics precisa ser configurado para exibir o tráfego.</p>
      )}
      {traffic?.status === 'error' && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm text-slate-700">Não foi possível carregar o tráfego dos artigos.</p>
          <button type="button" className={secondaryButton} onClick={onRetry}>Recarregar tráfego</button>
        </div>
      )}
      {traffic?.status === 'ready' && (
        <div className="grid gap-4 sm:grid-cols-[minmax(9rem,auto)_minmax(0,1fr)] sm:items-center sm:gap-8">
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-600">Visualizações no período</p>
            <p className="text-3xl font-extrabold tabular-nums text-slate-900">{numbers.format(traffic.totalViews)}</p>
          </div>
          <DailyViews daily={traffic.daily} />
        </div>
      )}
    </section>
  );
}

export function ArticleTrafficCounts({ counts }) {
  return (
    <span className="text-xs tabular-nums text-slate-600">
      <span className="block font-semibold text-slate-800">
        {numbers.format(counts.views)} {counts.views === 1 ? 'visualização' : 'visualizações'}
      </span>
      <span className="block">{numbers.format(counts.visitors)} {counts.visitors === 1 ? 'visitante' : 'visitantes'}</span>
    </span>
  );
}
