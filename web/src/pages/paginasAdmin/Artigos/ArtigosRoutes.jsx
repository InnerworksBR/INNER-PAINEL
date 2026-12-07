import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { Link, Outlet, useNavigate, useParams } from 'react-router-dom';
import { useArtigosAccess } from '../../../context/ArtigosAccessContext';
import api from '../../../services/api';
import { ArticleAlert, ArticleConfirmation, ArticleStatus, articleCard, primaryButton, secondaryButton } from './ArticleUi';
import { ArticleTraffic, ArticleTrafficCounts } from './ArticleTraffic';
import { ARTICLES_PATH, articleError, formatArticleDate } from './articleEditorial';

const ArtigoEditor = lazy(() => import('./ArtigoEditor'));

export function ArtigosAccessRoute() {
  const { access, checkAgain } = useArtigosAccess();

  if (access === 'allowed') return <Outlet />;

  return (
    <section className={`${articleCard} mx-auto max-w-4xl p-5 sm:p-6`}>
      {access === 'checking' ? (
        <p role="status" className="text-sm text-slate-600">Verificando acesso aos artigos…</p>
      ) : (
        <>
          <h1 className="text-xl font-bold text-slate-900">
            {access === 'denied' ? 'Acesso restrito' : 'Não foi possível verificar o acesso'}
          </h1>
          <p className="mt-2 text-sm text-slate-700">
            {access === 'denied'
              ? 'Sua conta não tem permissão para editar artigos do site.'
              : 'Tente verificar a permissão novamente.'}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {access === 'error' && (
              <button type="button" className={primaryButton} onClick={checkAgain}>Tentar novamente</button>
            )}
            <Link className={secondaryButton} to="/admin">Voltar ao início do painel</Link>
          </div>
        </>
      )}
    </section>
  );
}

export function ArtigosList() {
  const navigate = useNavigate();
  const creationId = useRef(null);
  const creationRequest = useRef(null);
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [deletion, setDeletion] = useState(null);
  const [deleteNotice, setDeleteNotice] = useState('');
  const [trafficDays, setTrafficDays] = useState(30);
  const [trafficAttempt, setTrafficAttempt] = useState(0);
  const [trafficResult, setTrafficResult] = useState(null);
  const current = result?.page === page && result?.attempt === attempt ? result : null;
  const trafficKey = `${page}/${trafficDays}/${trafficAttempt}`;
  const traffic = trafficResult?.key === trafficKey ? trafficResult.data : null;
  const counts = traffic?.byArticle;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.get(ARTICLES_PATH, { params: { page }, signal }).then(({ data }) => {
      if (!signal.aborted) setResult({ page, attempt, data });
    }).catch(error => {
      if (!signal.aborted) {
        setResult({ page, attempt, error: articleError(error, 'Não foi possível carregar os artigos.') });
      }
    });
    return () => controller.abort();
  }, [page, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.get(`${ARTICLES_PATH}/analytics`, { params: { page, days: trafficDays }, signal }).then(({ data }) => {
      if (!signal.aborted) setTrafficResult({ key: trafficKey, data });
    }).catch(() => {
      if (!signal.aborted) setTrafficResult({ key: trafficKey, data: { status: 'error' } });
    });
    return () => controller.abort();
  }, [page, trafficDays, trafficKey]);

  useEffect(() => () => creationRequest.current?.abort(), []);

  async function createArticle() {
    if (creationRequest.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    creationRequest.current = controller;
    setCreating(true);
    setCreateError('');
    try {
      creationId.current ??= crypto.randomUUID();
      const { data } = await api.post(ARTICLES_PATH, { id: creationId.current }, { signal });
      if (!signal.aborted) navigate(`${ARTICLES_PATH}/${data.article.id}`);
    } catch (error) {
      if (!signal.aborted) setCreateError(articleError(error, 'Não foi possível criar o artigo. Tente novamente.'));
    } finally {
      creationRequest.current = null;
      if (!signal.aborted) setCreating(false);
    }
  }

  function refreshArticles() {
    setAttempt(value => value + 1);
    setTrafficAttempt(value => value + 1);
  }

  function closeDeletion() {
    if (deletion.stale) refreshArticles();
    setDeletion(null);
  }

  async function deleteArticle() {
    if (deletion.busy) return;
    const { article } = deletion;
    setDeletion({ article, busy: true });
    try {
      await api.delete(ARTICLES_PATH + '/' + encodeURIComponent(article.id), {
        data: { version: article.version },
      });
      if (page > 1 && current?.data?.articles.length === 1) setPage(page - 1);
      refreshArticles();
      setDeletion(null);
      setDeleteNotice('Artigo excluído.');
    } catch (error) {
      const stale = error.response?.status === 409;
      setDeletion({
        article,
        busy: false,
        stale,
        error: stale
          ? 'O artigo foi alterado. Atualize a lista e confira o artigo antes de excluir.'
          : articleError(error, 'Não foi possível excluir o artigo. Tente novamente.'),
      });
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Artigos do site</h1>
        <button type="button" className={primaryButton} disabled={creating} onClick={createArticle}>
          <Plus size={17} aria-hidden="true" />
          {creating ? 'Criando artigo…' : 'Novo artigo'}
        </button>
      </header>

      {createError && <ArticleAlert>{createError}</ArticleAlert>}
      {deleteNotice && <p role="status" className="text-sm font-medium text-emerald-800">{deleteNotice}</p>}
      <ArticleTraffic
        days={trafficDays}
        onDaysChange={setTrafficDays}
        traffic={traffic}
        onRetry={() => setTrafficAttempt(value => value + 1)}
      />
      <section className={articleCard} aria-label="Lista de artigos" aria-busy={!current}>
        {!current && <p role="status" className="p-5 text-sm text-slate-600">Carregando artigos…</p>}
        {current?.error && (
          <div className="space-y-3 p-5">
            <ArticleAlert>{current.error}</ArticleAlert>
            <button type="button" className={secondaryButton} onClick={() => setAttempt(value => value + 1)}>
              Tentar novamente
            </button>
          </div>
        )}
        {current?.data?.articles.length === 0 && (
          <p className="p-5 text-sm text-slate-600">{page === 1 ? 'Nenhum artigo criado.' : 'Nenhum artigo nesta página.'}</p>
        )}
        {current?.data?.articles.length > 0 && (
          <ul className="divide-y divide-slate-200">
            {current.data.articles.map(article => {
              const title = article.title.trim() || 'Artigo sem título';
              return (
                <li key={article.id} className="flex items-center">
                  <Link
                    to={`${ARTICLES_PATH}/${article.id}`}
                    className={`grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-4 hover:bg-slate-50 sm:gap-x-5 sm:px-5 ${counts
                      ? 'sm:grid-cols-[minmax(0,1fr)_auto_minmax(7rem,auto)_auto_auto]'
                      : 'sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]'}`}
                  >
                    <span className="break-words text-sm font-bold text-slate-900">{title}</span>
                    <ArticleStatus status={article.status} />
                    {counts && (counts[article.id]
                      ? <ArticleTrafficCounts counts={counts[article.id]} />
                      : <span className="text-xs text-slate-500">Sem dados de tráfego</span>)}
                    <span className="col-start-1 text-xs text-slate-600 sm:col-auto">Editado em {formatArticleDate(article.updatedAt)}</span>
                    <ChevronRight size={17} className="col-start-2 row-start-2 justify-self-end text-slate-500 sm:col-auto sm:row-auto" aria-hidden="true" />
                  </Link>
                  <button
                    type="button"
                    className="mr-4 inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-red-700 hover:bg-red-50 sm:mr-5"
                    aria-label={'Excluir ' + title}
                    onClick={() => {
                      setDeleteNotice('');
                      setDeletion({ article, busy: false });
                    }}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                    <span className="hidden lg:inline">Excluir</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {(page > 1 || current?.data?.hasMore) && (
          <nav aria-label="Páginas de artigos" className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 p-4">
            <button type="button" className={secondaryButton} disabled={page === 1 || !current} onClick={() => setPage(value => value - 1)}>
              Anterior
            </button>
            <span className="text-sm text-slate-700">Página {page}</span>
            <button type="button" className={secondaryButton} disabled={!current?.data?.hasMore} onClick={() => setPage(value => value + 1)}>
              Próxima
            </button>
          </nav>
        )}
      </section>
      {deletion && (
        <ArticleConfirmation
          title="Excluir artigo"
          label={deletion.stale ? 'Atualizar lista' : 'Confirmar exclusão'}
          danger={!deletion.stale}
          busy={deletion.busy}
          error={deletion.error}
          onConfirm={deletion.stale ? closeDeletion : deleteArticle}
          onCancel={closeDeletion}
        >
          <p><strong>{deletion.article.title.trim() || 'Artigo sem título'}</strong> será removido do painel.</p>
          {deletion.article.status === 'published' && <p className="mt-2">A página pública sairá do ar.</p>}
        </ArticleConfirmation>
      )}
    </div>
  );
}

function LoadArticle({ id }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.get(`${ARTICLES_PATH}/${encodeURIComponent(id)}`, { signal }).then(({ data }) => {
      if (!signal.aborted) setResult({ article: data.article });
    }).catch(error => {
      if (!signal.aborted) setResult({ error: articleError(error, 'Não foi possível carregar o artigo.') });
    });
    return () => controller.abort();
  }, [id, attempt]);

  if (result?.article) {
    return (
      <Suspense fallback={<p role="status" className="text-sm text-slate-600">Carregando editor…</p>}>
        <ArtigoEditor initialArticle={result.article} />
      </Suspense>
    );
  }

  return (
    <section className={`${articleCard} mx-auto max-w-4xl space-y-4 p-5 sm:p-6`}>
      <Link to={ARTICLES_PATH} className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-700 hover:underline">
        <ArrowLeft size={16} aria-hidden="true" /> Artigos do site
      </Link>
      {!result && <p role="status" className="text-sm text-slate-600">Carregando artigo…</p>}
      {result?.error && (
        <>
          <ArticleAlert>{result.error}</ArticleAlert>
          <button type="button" className={secondaryButton} onClick={() => {
            setResult(null);
            setAttempt(value => value + 1);
          }}>Tentar novamente</button>
        </>
      )}
    </section>
  );
}

export function ArtigoRoute() {
  const { articleId } = useParams();
  return <LoadArticle key={articleId} id={articleId} />;
}
