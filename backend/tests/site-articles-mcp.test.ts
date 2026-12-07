import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/server';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import sharp from 'sharp';
import { buildApp } from '../src/app';

const endpoint = '/mcp/artigos';
const metadata = '/.well-known/oauth-protected-resource/mcp/artigos';
const resource = 'https://portal.example.com' + endpoint;
const issuer = 'https://editorial.example.com/';
const jwksUrl = issuer + '.well-known/jwks.json';
const actor = { id: '10000000-0000-4000-8000-000000000001', email: 'editor@example.com' };
const articleId = '20000000-0000-4000-8000-000000000002';
const requestId = '30000000-0000-4000-8000-000000000003';
const bannerRequestId = '40000000-0000-4000-8000-000000000004';
const browserOrigin = 'https://client.example.com';
const subject = 'identity|editor';
const scope = 'articles:write';
const entraTenant = '50000000-0000-4000-8000-000000000005';
const entraApplication = '60000000-0000-4000-8000-000000000006';
const entraUser = '70000000-0000-4000-8000-000000000007';
const entraBase = 'https://login.microsoftonline.com/' + entraTenant;
const draft = {
  id: articleId, slug: null, version: 1, title: '', summary: '', cover: null, blocks: [],
  status: 'draft', revisions: [], publishedAt: null, updatedAt: '2026-12-06T12:00:00Z',
};
const ok = (data: unknown) => ({ data, error: null });
const databaseError = (code: string) => ({ data: null, error: { code, message: 'mensagem interna' } });

async function setup(t: TestContext, enabled = true, useEntra = false) {
  const env = {
    SUPABASE_URL: 'http://127.0.0.1:1',
    SUPABASE_KEY: 'test-public',
    SUPABASE_SERVICE_ROLE_KEY: 'test-private',
    JWT_SECRET: 'test-jwt-secret',
    SITE_ARTICLES_ENABLED: String(enabled),
    SITE_ARTICLES_MCP_ENABLED: 'true',
    SITE_ARTICLES_MCP_RESOURCE_URL: resource,
    SITE_ARTICLES_MCP_OAUTH_ISSUER: issuer,
    SITE_ARTICLES_MCP_OAUTH_JWKS_URL: jwksUrl,
    SITE_ARTICLES_MCP_ENTRA_TENANT_ID: useEntra ? entraTenant : '',
    SITE_ARTICLES_MCP_ENTRA_APPLICATION_ID: useEntra ? entraApplication : '',
    SITE_ARTICLES_MCP_EDITOR_MAP: JSON.stringify({ [useEntra ? entraUser : subject]: actor.id }),
    SITE_ARTICLES_MCP_BROWSER_ORIGINS: browserOrigin,
    SITE_ARTICLES_IMAGE_OPENAI_API_KEY: 'image-test-secret',
    SITE_ARTICLES_IMAGE_MODEL: 'image-test-model',
  };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'RS256' };
  const fakeImage = await sharp({ create: {
    width: 48, height: 32, channels: 3, background: '#345469',
  } }).png().toBuffer();
  const state = {
    allowed: true, imageStatus: 200, imageDelay: undefined as Promise<void> | undefined,
    article: { ...draft } as Record<string, unknown>,
    media: new Set<string>(),
    storage: new Map<string, Buffer>(),
    rpc: [] as string[],
    imageRequests: [] as Record<string, unknown>[],
  };
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === jwksUrl || String(input) === entraBase + '/discovery/v2.0/keys') {
      return Response.json({ keys: [jwk] });
    }
    assert.equal(String(input), 'https://api.openai.com/v1/images/generations');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer image-test-secret');
    state.imageRequests.push(JSON.parse(String(init?.body)));
    await state.imageDelay;
    return state.imageStatus === 200
      ? Response.json({ data: [{ b64_json: fakeImage.toString('base64') }] })
      : Response.json({ error: 'segredo do provedor' }, { status: state.imageStatus });
  });
  const app = buildApp({ logger: false });
  t.after(() => app.close());
  await app.ready();
  t.mock.method(app.supabaseAdmin, 'from', (table: string) => {
    assert.equal(table, 'system_settings');
    return { select: async () => ok([]) };
  });
  t.mock.method(app.supabaseAdmin.auth.admin, 'getUserById', async (id: string) => {
    assert.equal(id, actor.id);
    return ok({ user: actor });
  });
  t.mock.method(app.supabaseAdmin, 'rpc', async (name: string, args: Record<string, unknown>) => {
    state.rpc.push(name);
    assert.equal(args.p_actor_id, actor.id);
    if (name === 'site_article_allowed') return ok(state.allowed);
    if (args.p_article_id !== articleId) return databaseError('P0002');
    switch (name) {
      case 'site_article_create':
      case 'site_article_get':
        return ok(state.article);
      case 'site_article_add_media':
        assert.equal(args.p_width, 48);
        assert.equal(args.p_height, 32);
        state.media.add(String(args.p_media_id));
        return ok(null);
      case 'site_article_save':
        if (args.p_version !== state.article.version) return databaseError('PT409');
        state.article = {
          ...state.article, version: 2, title: args.p_title, summary: args.p_summary,
          cover: args.p_cover, blocks: args.p_blocks,
        };
        return ok(state.article);
      case 'site_article_transition':
        assert.equal(args.p_actor_email, actor.email);
        assert.equal(args.p_action, 'publish');
        assert.equal(args.p_request_id, requestId);
        if (args.p_version !== state.article.version) return databaseError('PT409');
        state.article = { ...state.article, status: 'published', slug: 'guia-de-backup', version: 3 };
        return ok(state.article);
      default:
        throw new Error('RPC inesperada: ' + name);
    }
  });
  t.mock.method(app.supabaseAdmin.storage, 'from', (bucket: string) => {
    assert.equal(bucket, 'site-articles');
    return {
      async upload(path: string, file: Buffer, options: { contentType: string }) {
        assert.equal(options.contentType, 'image/webp');
        state.storage.set(path, file);
        return ok({ path });
      },
    };
  });
  async function token(claims: {
    sub?: string; aud?: string; iss?: string; scope?: string; exp?: string; tid?: string; oid?: string;
  } = {}) {
    const permissions = useEntra
      ? { scp: claims.scope ?? 'articles.write', tid: claims.tid ?? entraTenant, oid: claims.oid ?? entraUser, ver: '2.0' }
      : { scope: claims.scope ?? scope };
    return new SignJWT(permissions)
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(claims.iss ?? (useEntra ? entraBase + '/v2.0' : issuer))
      .setAudience(claims.aud ?? (useEntra ? entraApplication : resource))
      .setSubject(claims.sub ?? subject).setExpirationTime(claims.exp ?? '5m')
      .sign(privateKey);
  }
  async function mcp(method: string, params?: object, authorization?: string, origin?: string) {
    return app.inject({
      method: 'POST', url: endpoint,
      headers: {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...(authorization ? { authorization: 'Bearer ' + authorization } : {}),
        ...(origin ? { origin } : {}),
      },
      payload: { jsonrpc: '2.0', id: 1, method, params },
    });
  }
  const accessToken = await token();
  async function call(name: string, args: object) {
    const response = await mcp('tools/call', { name, arguments: args }, accessToken);
    assert.equal(response.statusCode, 200, response.body);
    return rpcResponse(response).result;
  }
  async function completeBanner(args: { id: string; prompt: string; alt: string; requestId: string }) {
    for (let attempt = 0; attempt < 30; attempt++) {
      const result = await call('gerar_banner', args);
      if (result.structuredContent?.status !== 'processing') return result;
      await sleep(15);
    }
    assert.fail('O banner de teste não terminou.');
  }
  return { app, state, mcp, token, accessToken, call, completeBanner };
}

function rpcResponse(response: { body: string; json: () => any; headers: Record<string, unknown> }) {
  if (!String(response.headers['content-type']).startsWith('text/event-stream')) return response.json();
  const eventData = response.body.split('\n').find(line => line.startsWith('data: '));
  assert.ok(eventData, response.body);
  return JSON.parse(eventData.slice(6));
}

test('publica metadados OAuth, exige token e valida a origem HTTP', async t => {
  const { app, state, mcp, accessToken } = await setup(t);
  const discovery = await app.inject({ url: metadata });
  assert.equal(discovery.statusCode, 200);
  assert.deepEqual(discovery.json(), {
    resource, authorization_servers: [issuer], scopes_supported: [scope], bearer_methods_supported: ['header'],
  });
  const blocked = await mcp('tools/list');
  assert.equal(blocked.statusCode, 401);
  assert.match(String(blocked.headers['www-authenticate']), /oauth-protected-resource\/mcp\/artigos/);
  assert.equal((await mcp('tools/list', {}, accessToken, 'https://random.example')).statusCode, 403);
  assert.deepEqual(state.rpc, []);
});

test('permite preflight do navegador configurado e expõe o desafio OAuth', async t => {
  const { app, mcp } = await setup(t);
  const preflight = await app.inject({
    method: 'OPTIONS', url: endpoint,
    headers: { origin: browserOrigin, 'access-control-request-method': 'POST',
      'access-control-request-headers': 'Authorization, MCP-Method, MCP-Protocol-Version' },
  });
  assert.equal(preflight.statusCode, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], browserOrigin);
  assert.match(String(preflight.headers['access-control-allow-headers']), /MCP-Method/);
  const challenge = await mcp('tools/list', {}, undefined, browserOrigin);
  assert.equal(challenge.statusCode, 401);
  assert.equal(challenge.headers['access-control-allow-origin'], browserOrigin);
  assert.match(String(challenge.headers['access-control-expose-headers']), /WWW-Authenticate/);
});

test('anuncia OAuth do Entra e vincula o editor pelo oid estável do tenant', async t => {
  const { app, mcp, token } = await setup(t, true, true);
  const discovery = await app.inject({ url: metadata });
  assert.deepEqual(discovery.json().authorization_servers, [entraBase + '/oauth21/2026-08']);
  assert.deepEqual(discovery.json().scopes_supported, [resource + '/articles.write']);
  assert.equal((await mcp('tools/list', {}, await token({ sub: 'pairwise-client-1' }))).statusCode, 200);
  assert.equal((await mcp('tools/list', {}, await token({ sub: 'pairwise-client-2' }))).statusCode, 200);
  assert.equal((await mcp('tools/list', {}, await token({ aud: resource }))).statusCode, 401);
  assert.equal((await mcp('tools/list', {}, await token({ tid: 'other-tenant' }))).statusCode, 401);
  assert.equal((await mcp('tools/list', {}, await token({ oid: 'other-editor' }))).statusCode, 403);
  assert.equal((await mcp('tools/list', {}, await token({ scope: 'User.Read' }))).statusCode, 403);
});

test('rejeita tokens fora do escopo editorial e revoga acesso na requisição seguinte', async t => {
  const { state, mcp, token, accessToken } = await setup(t);
  for (const claims of [{ aud: issuer }, { iss: 'https://other.example/' }, { exp: '1 second ago' }]) {
    assert.equal((await mcp('tools/list', {}, await token(claims))).statusCode, 401);
  }
  for (const claims of [{ sub: 'identity|unmapped' }, { scope: 'openid' }]) {
    assert.equal((await mcp('tools/list', {}, await token(claims))).statusCode, 403);
  }
  assert.deepEqual(state.rpc, []);
  assert.equal((await mcp('tools/list', {}, accessToken)).statusCode, 200);
  state.allowed = false;
  const denied = await mcp('tools/call', { name: 'gerar_banner', arguments: { id: articleId } }, accessToken);
  assert.equal(denied.statusCode, 403);
  assert.deepEqual(state.imageRequests, []);
});

test('o SDK cliente conecta por Streamable HTTP e descobre as ferramentas editoriais', async t => {
  const { app, accessToken } = await setup(t);
  const client = new Client({ name: 'editorial-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { authorization: 'Bearer ' + accessToken } },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const response = await app.inject({
        method: request.method as 'POST' | 'GET' | 'DELETE',
        url: new URL(request.url).pathname,
        headers: Object.fromEntries(request.headers),
        payload: request.body ? await request.text() : undefined,
      });
      const headers = new Headers();
      for (const [key, value] of Object.entries(response.headers)) {
        if (typeof value === 'string') headers.set(key, value);
      }
      return new Response(response.body || null, { status: response.statusCode, headers });
    },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), [
      'consultar_artigo', 'criar_rascunho', 'gerar_banner', 'publicar_artigo', 'salvar_artigo',
    ]);
    assert.equal(tools.find(tool => tool.name === 'publicar_artigo')?.annotations?.destructiveHint, true);
    const article = await client.callTool({ name: 'consultar_artigo', arguments: { id: articleId } });
    assert.equal((article.structuredContent?.article as { id: string }).id, articleId);
  } finally {
    await client.close();
  }
});

test('aceita uma chamada MCP 2026-07-28 sem sessão', async t => {
  const { app, accessToken } = await setup(t);
  const protocolVersion = '2026-07-28';
  const response = await app.inject({
    method: 'POST', url: endpoint,
    headers: {
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer ' + accessToken,
      'mcp-protocol-version': protocolVersion,
      'mcp-method': 'tools/call',
      'mcp-name': 'consultar_artigo',
    },
    payload: {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: {
        name: 'consultar_artigo', arguments: { id: articleId },
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: protocolVersion,
          [CLIENT_CAPABILITIES_META_KEY]: {},
          [CLIENT_INFO_META_KEY]: { name: 'editorial-test', version: '1.0.0' },
        },
      },
    },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(rpcResponse(response).result.structuredContent.article.id, articleId);
});

test('cria rascunho, gera capa privada, salva a composição e publica com auditoria', async t => {
  const { call, mcp, state, accessToken, completeBanner } = await setup(t);
  const initialize = await mcp('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'editorial-test', version: '1.0.0' },
  }, accessToken);
  assert.equal(initialize.statusCode, 200);
  assert.equal(rpcResponse(initialize).result.serverInfo.name, 'innerworks-artigos');

  const created = await call('criar_rascunho', { id: articleId });
  assert.equal(created.structuredContent.article.status, 'draft');
  assert.equal(created.structuredContent.article.publicUrl, null);

  const banner = await completeBanner({
    id: articleId, requestId: bannerRequestId,
    prompt: 'Ilustração editorial sobre cópias de segurança', alt: 'Duas unidades de armazenamento',
  });
  const { cover } = banner.structuredContent;
  assert.equal(cover.alt, 'Duas unidades de armazenamento');
  assert.ok(banner.content.some((item: { type: string }) => item.type === 'image'));
  assert.ok(state.media.has(cover.mediaId));
  const stored = state.storage.get(cover.mediaId + '.webp');
  assert.ok(stored);
  assert.equal((await sharp(stored).metadata()).format, 'webp');
  assert.equal(state.imageRequests[0].size, '1536x1024');
  assert.equal(state.imageRequests[0].model, 'image-test-model');
  assert.equal(state.article.status, 'draft');

  const saved = await call('salvar_artigo', {
    id: articleId, version: 1, title: 'Guia de backup', summary: 'Um guia para validar cópias', cover,
    blocks: [{ type: 'paragraph', text: 'Verifique se os backups podem ser restaurados.' }],
  });
  assert.equal(saved.structuredContent.article.version, 2);
  assert.deepEqual(saved.structuredContent.article.cover, cover);
  const stale = await call('publicar_artigo', { id: articleId, version: 1, requestId });
  assert.equal(stale.isError, true);
  assert.equal(stale.structuredContent.statusCode, 409);
  const published = await call('publicar_artigo', { id: articleId, version: 2, requestId });
  assert.equal(published.structuredContent.article.status, 'published');
  assert.equal(published.structuredContent.article.publicUrl, 'https://innerworks.com.br/artigos/guia-de-backup');
});

test('uma falha do provedor mantém o artigo e seu bucket intactos', async t => {
  const { completeBanner, state } = await setup(t);
  state.imageStatus = 429;
  const banner = await completeBanner({ id: articleId, requestId: bannerRequestId, prompt: 'Capa editorial', alt: 'Uma capa' });
  assert.equal(banner.isError, true);
  assert.equal(banner.structuredContent.statusCode, 502);
  assert.doesNotMatch(JSON.stringify(banner), /segredo do provedor/);
  assert.equal(state.storage.size, 0);
  assert.equal(state.article.cover, null);
});

test('a geração responde antes do provedor e a consulta do mesmo pedido usa apenas uma imagem', async t => {
  const { call, completeBanner, state } = await setup(t);
  let release = () => {};
  state.imageDelay = new Promise<void>(resolve => { release = resolve; });
  t.after(release);
  const args = { id: articleId, requestId: bannerRequestId, prompt: 'Capa editorial', alt: 'Uma capa' };
  assert.equal((await call('gerar_banner', args)).structuredContent.status, 'processing');
  assert.equal((await call('gerar_banner', args)).structuredContent.status, 'processing');
  assert.equal(state.imageRequests.length, 1);
  assert.equal(state.storage.size, 0);
  release();
  const banner = await completeBanner(args);
  assert.equal(banner.structuredContent.status, 'ready');
  assert.equal(state.imageRequests.length, 1);
  assert.equal(state.storage.size, 1);
});

test('o MCP também fica desabilitado quando os artigos estão desabilitados', async t => {
  const { mcp, accessToken } = await setup(t, false);
  assert.equal((await mcp('tools/list', {}, accessToken)).statusCode, 404);
});
