import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ArticleRequestError,
  readArticleDeleteVersion,
  readArticleTransition,
  readCreateArticle,
  readSaveArticle,
  readUuid,
  type ArticleContent,
} from './site-article-content';

const DEFAULT_PUBLIC_ORIGIN = 'https://innerworks.com.br';
export const EDITORIAL_ACCESS_DENIED = 'Você não tem acesso à edição de artigos.';
const rpcErrors = new Map<string, [number, string]>([
  ['42501', [403, EDITORIAL_ACCESS_DENIED]],
  ['P0002', [404, 'Artigo ou revisão não encontrado.']],
  ['PT409', [409, 'O artigo foi alterado. Atualize a página e tente novamente.']],
  ['PT422', [422, 'Confira os dados do artigo e as imagens vinculadas.']],
]);

export interface ArticleListRow {
  id: string;
  slug: string | null;
  version: number;
  title: string;
  status: 'draft' | 'published' | 'unpublished';
  publishedAt: string | null;
  updatedAt: string;
}

interface ArticleDetail extends ArticleListRow, ArticleContent {
  publishedRevisionId: string | null;
  hasDraftChanges: boolean;
  revisions: { id: string; title: string; publishedAt: string }[];
}

type ArticleActor = { id: string; email: string };
type ArticleAction = 'publish' | 'unpublish' | 'restore';
type AuditContext = { ip: string; userAgent: string };

export function editorialRpcError(error: unknown) {
  if (error instanceof ArticleRequestError) return error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
  const mapped = typeof code === 'string' ? rpcErrors.get(code) : undefined;
  return mapped ? new ArticleRequestError(mapped[1], mapped[0]) : undefined;
}

export async function articleRpc<T>(db: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw error;
  return data as T;
}

export function articlePublicOrigin(warn: (message: string) => void, configured = process.env.SITE_ARTICLES_PUBLIC_ORIGIN) {
  if (!configured) return DEFAULT_PUBLIC_ORIGIN;
  try {
    const url = new URL(configured);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
  } catch {
    // Use the public site when the optional value is invalid.
  }
  warn('SITE_ARTICLES_PUBLIC_ORIGIN inválida. Usando o domínio público padrão.');
  return DEFAULT_PUBLIC_ORIGIN;
}

export function articleEditorial(db: SupabaseClient, publicOrigin: string) {
  const withPublicUrl = <T extends ArticleListRow>(article: T) => ({
    ...article,
    publicUrl: article.status === 'published' && article.slug
      ? publicOrigin + '/artigos/' + encodeURIComponent(article.slug)
      : null,
  });
  return {
    withPublicUrl,
    async allowed(actorId: string) {
      return await articleRpc<boolean>(db, 'site_article_allowed', { p_actor_id: actorId }) === true;
    },
    async create(actorId: string, body: unknown) {
      return withPublicUrl(await articleRpc<ArticleDetail>(db, 'site_article_create', {
        p_actor_id: actorId,
        p_article_id: readCreateArticle(body),
      }));
    },
    async get(actorId: string, id: unknown) {
      return withPublicUrl(await articleRpc<ArticleDetail>(db, 'site_article_get', {
        p_actor_id: actorId,
        p_article_id: readUuid(id),
      }));
    },
    async save(actorId: string, id: unknown, body: unknown) {
      const articleId = readUuid(id);
      const { version, title, summary, cover, blocks } = readSaveArticle(body);
      return withPublicUrl(await articleRpc<ArticleDetail>(db, 'site_article_save', {
        p_actor_id: actorId,
        p_article_id: articleId,
        p_version: version,
        p_title: title,
        p_summary: summary,
        p_cover: cover,
        p_blocks: blocks,
      }));
    },
    async remove(actor: ArticleActor, id: unknown, body: unknown, audit: AuditContext) {
      await articleRpc<void>(db, 'site_article_delete', {
        p_actor_id: actor.id,
        p_actor_email: actor.email,
        p_article_id: readUuid(id),
        p_version: readArticleDeleteVersion(body),
        p_ip: audit.ip,
        p_user_agent: audit.userAgent,
      });
    },
    async transition(actor: ArticleActor, id: unknown, action: ArticleAction, body: unknown, audit: AuditContext) {
      const articleId = readUuid(id);
      const { version, requestId, revisionId } = readArticleTransition(body, action === 'restore');
      return withPublicUrl(await articleRpc<ArticleDetail>(db, 'site_article_transition', {
        p_actor_id: actor.id,
        p_actor_email: actor.email,
        p_article_id: articleId,
        p_version: version,
        p_request_id: requestId,
        p_action: action,
        p_revision_id: revisionId,
        p_ip: audit.ip,
        p_user_agent: audit.userAgent,
      }));
    },
  };
}
