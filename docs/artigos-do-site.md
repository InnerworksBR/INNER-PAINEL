# Artigos do site

O INNER_PAINEL edita os rascunhos e publica versões no Supabase. O site Next.js lê a versão pública em cada requisição. O bucket privado `site-articles` entrega apenas as imagens vinculadas a uma versão publicada.

## Configuração por ambiente

| Aplicação | Variável | Valor |
|---|---|---|
| Backend do Painel | `SITE_ARTICLES_ENABLED` | `true` após validar o site. O padrão é `false`. |
| Backend do Painel | `SITE_ARTICLES_PUBLIC_ORIGIN` | Origem do site usada nos links do editor, por exemplo `https://innerworks.com.br`. |
| Backend do Painel | `SITE_ARTICLES_VERCEL_TOKEN` | Token com acesso ao projeto do site na Vercel. Configure como segredo do backend. |
| Backend do Painel | `SITE_ARTICLES_VERCEL_PROJECT_ID` | ID do projeto do site público na Vercel, com Web Analytics habilitado. |
| Backend do Painel | `SITE_ARTICLES_VERCEL_TEAM_ID` | ID da equipe da Vercel dona do projeto. Para projeto pessoal, deixe vazio. |
| Site Next.js | `SITE_ARTICLES_SUPABASE_URL` | URL do projeto Supabase do mesmo ambiente. |
| Site Next.js | `SITE_ARTICLES_SUPABASE_KEY` | Chave publishable ou JWT legado `anon`. A chave administrativa fica no backend do Painel. |
| Site Next.js | `SITE_ARTICLES_SITE_ORIGIN` | Origem canônica. Em homologação, usar a origem do próprio site de teste. |

A migração `backend/migration_029_site_articles.sql` parte das tabelas `public.profiles` e `public.admin_audit_logs` e requer a função `storage.allow_only_operation(text)`. Aplique a migração e depois inclua `site_public` na lista de schemas expostos pelo PostgREST, preservando os schemas existentes. Em Supabase local, ajuste `[api].schemas`. Em Supabase self-hosted, ajuste a lista usada pelo serviço PostgREST.

A leitura direta do bucket depende do Supabase self-hosted e de revalidação a cada requisição autenticada. Configure o proxy do Storage para respeitar a política de cache da origem e valide a retirada com o link direto previamente acessado. Ambientes com Smart CDN precisam de um único ponto de entrega das imagens, com a autorização checada fora do CDN.

O schema `site_editorial` é interno. As funções editoriais da Data API têm permissão de execução somente para `service_role`. O backend verifica o perfil ativo e a autorização editorial antes de executar as operações. Conceda acesso aos administradores indicados pela equipe, usando o UUID confirmado do perfil. O exemplo usa a variável `editor_id` do psql.

```sql
INSERT INTO site_editorial.publishers (user_id)
SELECT id FROM public.profiles
WHERE id = :'editor_id'::uuid AND role = 'admin' AND status = 'active'
ON CONFLICT DO NOTHING;
```

## Exclusão de artigos

Na lista **Artigos do site**, use a lixeira ao lado do artigo e confirme a exclusão. A ação remove o artigo da lista editorial. Se ele estiver publicado, a página e o acesso público às imagens saem do ar na mesma transação. O registro privado e as revisões permanecem disponíveis para auditoria.

Aplique `backend/migration_037_site_article_deletion.sql` antes de liberar a exclusão no frontend. Essa migração depende de `backend/migration_029_site_articles.sql`.

## Publicação por MCP

O MCP remoto do Painel usa Streamable HTTP com OAuth e atende às revisões
2025-11-25 e 2026-07-28 do protocolo. Em um cliente compatível,
um pedido possível é “Escreva um artigo de 600 palavras sobre testes de restauração
de backups, gere uma capa e publique no site da InnerWorks. Devolva o link.”
Para revisar antes, peça para salvar o rascunho com a capa e só solicite a
publicação depois da revisão.

| Ferramenta | Operação |
|---|---|
| `criar_rascunho` | Abre um rascunho com um UUID escolhido pelo cliente. Repetir o mesmo UUID recupera o artigo existente. |
| `consultar_artigo` | Recupera o conteúdo e a versão atual pelo UUID. |
| `gerar_banner` | Inicia a geração de uma imagem horizontal de 1536 × 1024. Repita os mesmos argumentos e `requestId` para consultar a geração e recuperar a capa WebP privada com o texto alternativo. |
| `salvar_artigo` | Salva título, resumo, blocos e capa na versão informada. Use o objeto `cover` devolvido pela geração. |
| `publicar_artigo` | Publica a versão salva, registra quem publicou e devolve o endereço público. |

O artigo precisa de título, resumo, corpo e capa com texto alternativo. Em caso
de conflito de versão, consulte o artigo antes de reaplicar a edição. Para
repetir uma publicação cuja resposta se perdeu, envie os mesmos `id`,
`version` e `requestId`. Para uma nova imagem, use um novo `requestId`.
O backend conserva o resultado da última geração de cada editor por dez minutos.
Execute o MCP em uma única réplica para que as consultas encontrem o trabalho
em andamento. Os arquivos de mídia já salvos continuam no Supabase após reiniciar o serviço.

### Habilitar no backend

1. Valide o fluxo de artigos do site e a permissão dos editores no Painel.
2. Configure um provedor OAuth compatível com o cliente de IA. Para Microsoft
   Entra ID, registre uma API de tenant único, emita access tokens v2.0 e
   configure o Application ID URI como a URL do MCP. Exponha o escopo delegado
   `articles.write` e use o Object ID do usuário do Entra no mapa editorial.
   [Guia de MCP do Microsoft Entra](https://learn.microsoft.com/en-us/entra/agent-id/secure-mcp-server-with-entra-id).
   Para Auth0 ou outro emissor, use
   Authorization Code com PKCE S256 e cadastro de clientes conforme o
   provedor e o cliente. A API editorial deve emitir tokens de acesso JWT
   RS256 com `iss` igual ao emissor configurado, `aud` incluindo a URL
   completa do MCP e `scope` contendo `articles:write`. Use o `sub` do
   token para mapear cada identidade OAuth ao UUID do editor correspondente.
   Para Auth0, o identificador da API é a URL do MCP e o tenant deve aceitar
   o parâmetro OAuth `resource`. [Guia de OAuth do Auth0 para MCP](https://auth0.com/ai/docs/mcp/overview).
3. Configure estas variáveis no backend e reinicie o serviço.

| Variável | Valor |
|---|---|
| `SITE_ARTICLES_ENABLED` | `true` |
| `SITE_ARTICLES_MCP_ENABLED` | `true` |
| `SITE_ARTICLES_MCP_RESOURCE_URL` | URL HTTPS pública do **backend**, por exemplo `https://api.exemplo.com/mcp/artigos`. |
| `SITE_ARTICLES_MCP_OAUTH_ISSUER` | Valor exato de `issuer` para provedores como Auth0. |
| `SITE_ARTICLES_MCP_OAUTH_JWKS_URL` | Valor HTTPS de `jwks_uri` para provedores como Auth0. |
| `SITE_ARTICLES_MCP_ENTRA_TENANT_ID` | ID do tenant Microsoft Entra. Use em conjunto com o ID da aplicação, em lugar de `OAUTH_ISSUER` e `OAUTH_JWKS_URL`. |
| `SITE_ARTICLES_MCP_ENTRA_APPLICATION_ID` | Application (client) ID da API registrada no Microsoft Entra. |
| `SITE_ARTICLES_MCP_EDITOR_MAP` | JSON no formato `{"subject-do-editor":"10000000-0000-4000-8000-000000000001"}`. Substitua os exemplos pelos valores de cada editor. |
| `SITE_ARTICLES_MCP_BROWSER_ORIGINS` | Origens HTTPS separadas por vírgula para clientes que chamam o MCP diretamente do navegador. Clientes remotos servidor a servidor dispensam essa variável. |
| `SITE_ARTICLES_IMAGE_OPENAI_API_KEY` | Chave de API da OpenAI. Se estiver vazia, o backend usa `OPENAI_API_KEY`, quando definida. |
| `SITE_ARTICLES_IMAGE_MODEL` | Modelo de imagem da OpenAI. O padrão é `gpt-image-2.5-flare`. |

Exponha `/mcp/artigos` e `/.well-known/oauth-protected-resource/mcp/artigos`
pelo mesmo domínio HTTPS do backend. O primeiro divulga o endereço dos
metadados na resposta OAuth `401`. O proxy precisa encaminhar os cabeçalhos
`Authorization`, `Accept`, `MCP-Protocol-Version`, `MCP-Method` e `MCP-Name`.

### Conectar o cliente de IA

Use a URL completa do MCP no cadastro de servidor remoto e selecione OAuth.
No ChatGPT, a conexão é um plugin MCP personalizado e depende do acesso do
usuário e do workspace à criação de plugins personalizados. Entre no provedor
OAuth com a identidade vinculada ao editor. [Conectar um servidor MCP ao ChatGPT](https://developers.openai.com/api/docs/guides/custom-mcp-server).

Em homologação, confirme que um editor autorizado consegue criar, gerar a capa
e publicar, que o link abre em uma sessão anônima e que a remoção do acesso
editorial bloqueia a próxima operação. Os testes locais do MCP usam respostas
simuladas do Supabase e da API de imagens.

## Homologação e liberação

O tráfego na tela **Artigos do site** usa os dados de produção do [Vercel Web Analytics](https://vercel.com/docs/analytics/web-analytics-api). A série inclui o dia atual, com datas em UTC e janelas de 7 e 30 dias, conforme o histórico disponível na Vercel. Os números por artigo incluem o histórico de artigos retirados do ar. Rascunhos que nunca foram publicados ainda não têm endereço público e aparecem sem métricas.

Após configurar as três variáveis da Vercel conforme o tipo de projeto, abra **Artigos do site** com uma conta editorial. Compare o resumo com o analytics de produção da rota `/artigos/[slug]` e os dados de um artigo com o filtro do seu endereço público. A edição continua disponível caso o serviço de analytics esteja indisponível.

1. Prepare um PostgreSQL, Auth e Storage de homologação. Use uma conta editorial de teste e uma conta de cliente para a verificação de permissões.
2. Execute `backend/tests/site-articles.integration.sql` contra a instância de teste com `ON_ERROR_STOP` ativo. O script abre uma transação e reverte seus dados.
3. Suba o Painel e o site de homologação apontando para esse projeto. O teste `node --test tests/site-articles.flow.e2e.mjs`, executado no diretório `backend`, usa as variáveis `ARTICLES_E2E_API_URL`, `ARTICLES_E2E_SITE_URL`, `ARTICLES_E2E_SUPABASE_URL`, `ARTICLES_E2E_ANON_KEY`, `ARTICLES_E2E_EDITOR_EMAIL`, `ARTICLES_E2E_EDITOR_PASSWORD`, `ARTICLES_E2E_CLIENT_EMAIL` e `ARTICLES_E2E_CLIENT_PASSWORD`. O teste aceita endereços locais para manter os dados de teste isolados. Para exercitar o sitemap, use a origem canônica de produção no Next.js local e mantenha a URL do teste e o Supabase no ambiente isolado.
4. Valide no navegador o editor, a prévia autenticada e os links do site em uma sessão anônima. Publique, salve uma edição em rascunho, publique a revisão e retire o artigo. Confira também o link direto de uma imagem e a saída do sitemap.
5. Em produção, aplique a migração e configure a leitura pública primeiro. Suba o backend com a edição desabilitada, publique o site e confirme a conexão com o Supabase, então habilite a edição e as contas autorizadas.

O plano de recuperação precisa guardar o banco e os objetos do bucket. Teste a restauração dos dois no mesmo ambiente de homologação. Para reverter a aplicação, desative a edição antes de reverter os deploys e conserve a migração aditiva e os objetos do bucket. Para retirar somente um conteúdo, use **Retirar do ar** no editor. O histórico permite restaurar uma versão anterior com o mesmo endereço.
