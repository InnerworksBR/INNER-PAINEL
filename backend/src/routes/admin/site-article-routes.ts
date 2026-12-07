import type { FastifyInstance, FastifyRequest } from 'fastify';
import { verifyAdmin } from '../../hooks/auth-hook';
import { ArticleRequestError, readPage, readUuid } from '../../services/site-article-content';
import {
  articleEditorial, articlePublicOrigin, articleRpc, editorialRpcError, EDITORIAL_ACCESS_DENIED, type ArticleListRow,
} from '../../services/site-article-editorial';
import { ARTICLE_IMAGE_BUCKET, readArticleImage, storeArticleImage } from '../../services/site-article-images';
import { getArticleAnalytics, getArticleAnalyticsConfig } from '../../services/site-article-analytics';

const PAGE_SIZE = 20;
const MISSING_IMAGE = 'Imagem não encontrada.';

type ArticleParams = { Params: { id: string } };
type MediaParams = { Params: { id: string; mediaId: string } };

export default async function siteArticleRoutes(fastify: FastifyInstance) {
  const db = fastify.supabaseAdmin;
  const enabled = process.env.SITE_ARTICLES_ENABLED === 'true';
  const publicOrigin = articlePublicOrigin(message => fastify.log.warn(message), enabled ? process.env.SITE_ARTICLES_PUBLIC_ORIGIN : '');
  const editor = articleEditorial(db, publicOrigin);

  async function allowed(request: FastifyRequest): Promise<boolean> {
    return enabled && await editor.allowed(request.user.user.id);
  }

  fastify.addHook('onRequest', async (_request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
  });
  fastify.addHook('onRequest', fastify.authenticate);
  fastify.addHook('onRequest', verifyAdmin);
  fastify.setErrorHandler((error, request, reply) => {
    const editorialError = editorialRpcError(error);
    if (editorialError) {
      return reply.code(editorialError.statusCode).send({ error: editorialError.message });
    }
    const properties = error && typeof error === 'object' ? error as Record<string, unknown> : {};
    const code = typeof properties.code === 'string' ? properties.code : '';
    const status = typeof properties.statusCode === 'number' ? properties.statusCode : 500;
    if (status === 413) {
      return reply.code(413).send({ error: 'O conteúdo do artigo deve ter até 256 KiB.' });
    }
    if (status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'Requisição inválida.' });
    }
    request.log.error({ errorCode: code }, 'Falha na operação editorial');
    return reply.code(500).send({ error: 'Não foi possível concluir a operação. Tente novamente.' });
  });

  fastify.get('/access', async request => ({ allowed: await allowed(request) }));

  await fastify.register(async routes => {
    routes.addHook('onRequest', async request => {
      if (!await allowed(request)) throw new ArticleRequestError(EDITORIAL_ACCESS_DENIED, 403);
    });

    routes.get<{ Querystring: { page?: unknown } }>('/', async request => {
      const articles = await articleRpc<ArticleListRow[]>(db, 'site_article_list', {
        p_actor_id: request.user.user.id,
        p_page: readPage(request.query.page),
      });
      return { articles: articles.slice(0, PAGE_SIZE).map(editor.withPublicUrl), hasMore: articles.length > PAGE_SIZE };
    });

    routes.get<{ Querystring: { page?: unknown; days?: unknown } }>('/analytics', async (request, reply) => {
      const page = readPage(request.query.page);
      const days = request.query.days ?? '30';
      if (days !== '7' && days !== '30') {
        throw new ArticleRequestError('Escolha um período de 7 ou 30 dias.', 422);
      }
      const config = getArticleAnalyticsConfig();
      if (!config) return { status: 'unconfigured' };

      const articles = await articleRpc<ArticleListRow[]>(db, 'site_article_list', {
        p_actor_id: request.user.user.id,
        p_page: page,
      });
      try {
        return await getArticleAnalytics(config, days === '7' ? 7 : 30, articles.slice(0, PAGE_SIZE));
      } catch {
        request.log.warn('Falha ao consultar o Vercel Web Analytics dos artigos');
        return reply.code(502).send({ error: 'Não foi possível carregar o tráfego dos artigos.' });
      }
    });

    routes.post('/', async (request, reply) => {
      const article = await editor.create(request.user.user.id, request.body);
      return reply.code(201).send({ article });
    });

    routes.get<ArticleParams>('/:id', async request => {
      return { article: await editor.get(request.user.user.id, request.params.id) };
    });

    routes.patch<ArticleParams>('/:id', { bodyLimit: 256 * 1024 }, async request => {
      return { article: await editor.save(request.user.user.id, request.params.id, request.body) };
    });

    routes.delete<ArticleParams>('/:id', async (request, reply) => {
      await editor.remove(request.user.user, request.params.id, request.body, {
        ip: request.ip,
        userAgent: request.headers['user-agent'] || '',
      });
      return reply.code(204).send();
    });

    routes.post<ArticleParams>('/:id/media', async (request, reply) => {
      const id = readUuid(request.params.id);
      const image = await readArticleImage(request);
      return reply.code(201).send(await storeArticleImage(db, request.user.user.id, id, image, request.log));
    });

    routes.get<MediaParams>('/:id/media/:mediaId', async (request, reply) => {
      const mediaId = readUuid(request.params.mediaId);
      const exists = await articleRpc<boolean>(db, 'site_article_get_media', {
        p_actor_id: request.user.user.id,
        p_article_id: readUuid(request.params.id),
        p_media_id: mediaId,
      });
      if (exists !== true) throw new ArticleRequestError(MISSING_IMAGE, 404);

      const { data, error } = await db.storage.from(ARTICLE_IMAGE_BUCKET).download(mediaId + '.webp');
      if (error) {
        if ('status' in error && Number(error.status) === 404) throw new ArticleRequestError(MISSING_IMAGE, 404);
        throw error;
      }
      return reply
        .type('image/webp')
        .header('X-Content-Type-Options', 'nosniff')
        .send(Buffer.from(await data.arrayBuffer()));
    });

    for (const action of ['publish', 'unpublish', 'restore'] as const) {
      routes.post<ArticleParams>('/:id/' + action, async request => {
        const article = await editor.transition(request.user.user, request.params.id, action, request.body, {
          ip: request.ip,
          userAgent: request.headers['user-agent'] || '',
        });
        return { article };
      });
    }
  });
}
