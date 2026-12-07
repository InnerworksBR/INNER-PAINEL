import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createMcpHandler, McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { ArticleRequestError, readArticleAlt, readUuid } from '../services/site-article-content';
import {
  articleEditorial, articlePublicOrigin, editorialRpcError, EDITORIAL_ACCESS_DENIED,
} from '../services/site-article-editorial';
import { generateArticleBanner } from '../services/site-article-banner';
import { storeArticleImage } from '../services/site-article-images';

const endpoint = '/mcp/artigos';
const metadataPath = '/.well-known/oauth-protected-resource' + endpoint;
const defaultScope = 'articles:write';
const entraScope = 'articles.write';
const bannerResultTtlMs = 10 * 60_000;
const id = z.guid();
const version = z.number().int().positive().max(2147483647);
const cover = z.object({ mediaId: id, alt: z.string() });
const block = z.discriminatedUnion('type', [
  z.object({ type: z.literal('paragraph'), text: z.string() }),
  z.object({ type: z.literal('heading'), text: z.string() }),
  z.object({ type: z.literal('quote'), text: z.string() }),
  z.object({ type: z.literal('list'), ordered: z.boolean(), items: z.array(z.string()).max(30) }),
  cover.extend({ type: z.literal('image') }),
]);

interface BannerJob {
  requestId: string;
  fingerprint: string;
  result?: CallToolResult;
  expiry?: NodeJS.Timeout;
}

function httpsUrl(value: string | undefined) {
  const url = new URL(value?.trim() ?? '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('URL HTTPS inválida.');
  }
  return url;
}

function readOAuthConfig(resource: URL) {
  const tenantId = process.env.SITE_ARTICLES_MCP_ENTRA_TENANT_ID?.trim();
  const applicationId = process.env.SITE_ARTICLES_MCP_ENTRA_APPLICATION_ID?.trim();
  if (tenantId || applicationId) {
    const tenant = readUuid(tenantId);
    const authority = 'https://login.microsoftonline.com/' + tenant;
    return {
      tenant,
      authorizationServer: authority + '/oauth21/2026-08',
      issuer: authority + '/v2.0',
      jwksUrl: new URL(authority + '/discovery/v2.0/keys'),
      audience: readUuid(applicationId),
      requestedScope: resource.href + '/' + entraScope,
      tokenScope: entraScope,
    };
  }
  const issuer = process.env.SITE_ARTICLES_MCP_OAUTH_ISSUER?.trim() ?? '';
  httpsUrl(issuer);
  return {
    tenant: null,
    authorizationServer: issuer,
    issuer,
    jwksUrl: httpsUrl(process.env.SITE_ARTICLES_MCP_OAUTH_JWKS_URL),
    audience: resource.href,
    requestedScope: defaultScope,
    tokenScope: defaultScope,
  };
}

function readConfig() {
  const resource = httpsUrl(process.env.SITE_ARTICLES_MCP_RESOURCE_URL);
  if (resource.pathname !== endpoint) throw new Error('Caminho MCP inválido.');
  const authorization = readOAuthConfig(resource);
  const mapping: unknown = JSON.parse(process.env.SITE_ARTICLES_MCP_EDITOR_MAP ?? '{}');
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('Mapa editorial inválido.');
  const editors = new Map(Object.entries(mapping).map(([subject, actorId]) => [
    authorization.tenant ? readUuid(subject) : subject, readUuid(actorId),
  ]));
  if (!editors.size || editors.has('')) throw new Error('Mapa editorial vazio ou inválido.');
  const origins = new Set([resource.origin]);
  for (const value of (process.env.SITE_ARTICLES_MCP_BROWSER_ORIGINS ?? '').split(',')) {
    if (value.trim()) origins.add(httpsUrl(value).origin);
  }
  return { resource, authorization, editors, origins };
}

function toolResult(payload: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
}

export default async function siteArticlesMcp(fastify: FastifyInstance) {
  if (process.env.SITE_ARTICLES_ENABLED !== 'true' || process.env.SITE_ARTICLES_MCP_ENABLED !== 'true') return;
  let config: ReturnType<typeof readConfig>;
  try {
    config = readConfig();
  } catch {
    fastify.log.error('MCP de artigos desativado por configuração editorial ou OAuth inválida.');
    return;
  }
  const { createRemoteJWKSet, jwtVerify } = await import('jose');
  const { authorization } = config;
  const keys = createRemoteJWKSet(authorization.jwksUrl);
  const oauth = { securitySchemes: [{ type: 'oauth2', scopes: [authorization.requestedScope] }] };
  const database = fastify.supabaseAdmin;
  const editorial = articleEditorial(database, articlePublicOrigin(message => fastify.log.warn(message)));
  const bannerJobs = new Map<string, BannerJob>();
  const shutdown = new AbortController();
  fastify.addHook('onClose', async () => {
    shutdown.abort();
    for (const job of bannerJobs.values()) clearTimeout(job.expiry);
    bannerJobs.clear();
  });
  const resource = config.resource.href;
  const challenge = 'Bearer resource_metadata="' + config.resource.origin + metadataPath
    + '", scope="' + authorization.requestedScope + '"';

  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Vary', 'Origin');
    const origin = request.headers.origin;
    if (origin === undefined) return;
    if (!config.origins.has(origin)) return reply.code(403).send({ error: 'Origem HTTP não autorizada.' });
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Access-Control-Expose-Headers', 'WWW-Authenticate, MCP-Protocol-Version');
  });
  for (const path of [metadataPath, endpoint]) {
    fastify.options(path, { config: { cors: false } }, async (_request, reply) => reply
      .header('Access-Control-Allow-Methods', path === metadataPath ? 'GET, OPTIONS' : 'POST, OPTIONS')
      .header('Access-Control-Allow-Headers', 'Authorization, Accept, Content-Type, MCP-Protocol-Version, MCP-Method, MCP-Name')
      .code(204).send());
  }
  fastify.get(metadataPath, { config: { cors: false } }, async () => ({
    resource,
    authorization_servers: [authorization.authorizationServer],
    scopes_supported: [authorization.requestedScope],
    bearer_methods_supported: ['header'],
  }));

  fastify.route({
    method: ['POST', 'GET', 'DELETE'],
    url: endpoint,
    config: { cors: false },
    bodyLimit: 256 * 1024,
    handler: async (request, reply) => {
      const token = /^Bearer ([^\s,]+)$/i.exec(request.headers.authorization ?? '')?.[1];
      if (!token) {
        return reply.header('WWW-Authenticate', challenge).code(401).send({ error: 'Autenticação OAuth necessária.' });
      }
      let claims;
      try {
        ({ payload: claims } = await jwtVerify(token, keys, {
          issuer: authorization.issuer, audience: authorization.audience, algorithms: ['RS256'],
          requiredClaims: ['sub', 'exp'],
        }));
        if (authorization.tenant && (claims.tid !== authorization.tenant || claims.ver !== '2.0')) {
          throw new Error('Token fora do tenant editorial.');
        }
      } catch {
        return reply.header('WWW-Authenticate', challenge + ', error="invalid_token"')
          .code(401).send({ error: 'Token OAuth inválido ou expirado.' });
      }
      const tokenScopes = authorization.tenant ? claims.scp : claims.scope;
      if (typeof tokenScopes !== 'string' || !tokenScopes.split(/\s+/).includes(authorization.tokenScope)) {
        return reply.header('WWW-Authenticate', challenge + ', error="insufficient_scope"')
          .code(403).send({ error: 'O token OAuth não tem o escopo editorial.' });
      }
      const subject = authorization.tenant ? claims.oid : claims.sub;
      const actorId = typeof subject === 'string' && config.editors.get(
        authorization.tenant ? subject.toLowerCase() : subject,
      );
      if (!actorId || !await editorial.allowed(actorId)) {
        return reply.code(403).send({ error: EDITORIAL_ACCESS_DENIED });
      }
      if (request.method !== 'POST') return reply.header('Allow', 'POST').code(405).send();

      const buildServer = () => {
        const server = new McpServer({ name: 'innerworks-artigos', version: '1.0.0' }, {
          instructions: 'Crie um rascunho com UUID próprio e mantenha o ID durante o fluxo. '
            + 'Consulte a geração pendente mantendo o mesmo requestId. '
            + 'Antes de salvar, use a versão atual e inclua a cover de gerar_banner quando solicitada. '
            + 'Use publicar_artigo quando a pessoa pedir a publicação no site. Retorne publicUrl após publicar.',
        });
        async function run(operation: () => Promise<CallToolResult>): Promise<CallToolResult> {
          try {
            return await operation();
          } catch (error) {
            const mapped = editorialRpcError(error);
            if (!mapped) request.log.error('Falha na operação MCP de artigos.');
            return {
              ...toolResult({
                statusCode: mapped?.statusCode ?? 500,
                error: mapped?.message ?? 'Não foi possível concluir a operação editorial.',
              }),
              isError: true,
            };
          }
        }

        server.registerTool('criar_rascunho', {
          description: 'Cria um rascunho no site da InnerWorks. Reutilize o mesmo UUID ao repetir esta operação.',
          inputSchema: z.object({ id: id.describe('UUID único escolhido para este artigo') }),
          annotations: { idempotentHint: true, destructiveHint: false },
          _meta: oauth,
        }, args => run(async () => toolResult({ article: await editorial.create(actorId, args) })));

        server.registerTool('consultar_artigo', {
          description: 'Lê o artigo pelo ID e retorna o conteúdo editorial e a versão atual.',
          inputSchema: z.object({ id }),
          annotations: { readOnlyHint: true },
          _meta: oauth,
        }, args => run(async () => toolResult({ article: await editorial.get(actorId, args.id) })));

        server.registerTool('salvar_artigo', {
          description: 'Salva o conteúdo completo no rascunho. Preserve os blocos e a capa que devem continuar no artigo.',
          inputSchema: z.object({
            id, version, title: z.string().describe('Até 160 caracteres'),
            summary: z.string().describe('Até 320 caracteres'),
            cover: cover.nullable().describe('Capa retornada por gerar_banner ou null'),
            blocks: z.array(block).max(100),
          }),
          annotations: { destructiveHint: true },
          _meta: oauth,
        }, args => run(async () => toolResult({ article: await editorial.save(actorId, args.id, args) })));

        server.registerTool('gerar_banner', {
          description: 'Inicia a geração de uma capa horizontal e guarda a mídia no artigo. '
            + 'Se o status for processing, aguarde e repita os mesmos argumentos para consultar a geração. '
            + 'Quando estiver ready, use cover em salvar_artigo.',
          inputSchema: z.object({
            id, requestId: id.describe('UUID da geração. Reutilize ao consultar e use outro para uma nova imagem.'),
            prompt: z.string().trim().min(1).max(2000).describe('Descrição da imagem e da composição'),
            alt: z.string().trim().min(1).describe('Texto alternativo com até 240 caracteres'),
          }),
          annotations: { destructiveHint: false, openWorldHint: true, idempotentHint: true },
          _meta: oauth,
        }, args => run(async () => {
          const alt = readArticleAlt(args.alt);
          const articleId = readUuid(args.id);
          const requestId = readUuid(args.requestId);
          const fingerprint = createHash('sha256').update(JSON.stringify([articleId, args.prompt, alt])).digest('hex');
          const pending = () => toolResult({ status: 'processing', requestId, retryAfterSeconds: 5 });
          const previous = bannerJobs.get(actorId);
          if (previous?.requestId === requestId) {
            if (previous.fingerprint !== fingerprint) throw new ArticleRequestError('Reutilize os argumentos originais da geração.', 409);
            return previous.result ?? pending();
          }
          if (previous && !previous.result) throw new ArticleRequestError('Já existe uma geração de banner em andamento.', 409);
          clearTimeout(previous?.expiry);
          const job: BannerJob = { requestId, fingerprint };
          bannerJobs.set(actorId, job);
          void run(async () => {
            await editorial.get(actorId, articleId);
            const image = await generateArticleBanner(args.prompt, shutdown.signal);
            shutdown.signal.throwIfAborted();
            const stored = await storeArticleImage(database, actorId, articleId, image, request.log);
            const result = toolResult({
              status: 'ready', requestId,
              cover: { mediaId: stored.mediaId, alt }, width: stored.width, height: stored.height,
            });
            result.content.push({ type: 'image', mimeType: 'image/webp', data: image.data.toString('base64') });
            return result;
          }).then(result => {
            if (shutdown.signal.aborted) return;
            job.result = result;
            job.expiry = setTimeout(() => bannerJobs.delete(actorId), bannerResultTtlMs).unref();
          });
          return pending();
        }));

        server.registerTool('publicar_artigo', {
          description: 'Coloca a versão salva no ar em innerworks.com.br/artigos. '
            + 'Use somente após pedido explícito de publicação. Reutilize o requestId ao repetir a mesma publicação.',
          inputSchema: z.object({ id, version, requestId: id.describe('UUID único para esta tentativa de publicação') }),
          annotations: { idempotentHint: true, destructiveHint: true, openWorldHint: true },
          _meta: oauth,
        }, args => run(async () => {
          const { data, error } = await database.auth.admin.getUserById(actorId);
          if (error) throw error;
          const email = data.user?.email;
          if (!email) throw new ArticleRequestError('A conta editorial precisa de um e-mail para registrar a publicação.', 403);
          const article = await editorial.transition({ id: actorId, email }, args.id, 'publish', args, {
            ip: request.ip,
            userAgent: request.headers['user-agent'] || 'MCP',
          });
          return toolResult({ article });
        }));
        return server;
      };

      const headers = new Headers();
      for (const name of ['accept', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name', 'mcp-session-id']) {
        const value = request.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      const handler = createMcpHandler(buildServer);
      try {
        const response = await handler.fetch(new Request(resource, {
          method: 'POST', headers, body: JSON.stringify(request.body),
        }));
        reply.code(response.status);
        response.headers.forEach((value, name) => reply.header(name, value));
        return reply.send(response.body ? await response.text() : undefined);
      } finally {
        await handler.close();
      }
    },
  });
}
