# Operação da aba Eventos

O site apresenta o evento publicado em /eventos. No painel administrativo, **Eventos** reúne o cadastro, a análise das inscrições, os envios, as presenças e a exportação.

## Configuração dos ambientes

| Onde | Variável | Valor |
| --- | --- | --- |
| Backend do painel | EVENTS_PUBLIC_SITE_URL | Origem HTTPS do site institucional que recebe os links de verificação e ingresso. |
| Backend do painel | EVENTS_PROXY_KEY | Segredo compartilhado só com o servidor do site. |
| Backend do painel | EVENTS_TOKEN_SECRET | Segredo exclusivo e estável que assina os links e os QR Codes. |
| Backend do painel | SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM | Remetente transacional autorizado para verificar e-mails e enviar ingressos e lembretes. |
| Servidor Next.js | SITE_EVENTS_API_ORIGIN | Origem do Fastify alcançável pelo servidor Next.js, sem caminho. |
| Servidor Next.js | SITE_EVENTS_PROXY_KEY | Mesmo valor de EVENTS_PROXY_KEY do ambiente correspondente. |

Use valores aleatórios independentes para os dois segredos. Preserve a chave de assinatura enquanto houver ingressos em uso. Configure homologação e produção com origens, banco e credenciais próprias.

No deploy pela Vercel, habilitar as variáveis de sistema do projeto para que o limite de inscrições por origem use o IP repassado pela plataforma. [Configuração das variáveis de sistema](https://vercel.com/docs/environment-variables/system-environment-variables)

## Ordem da publicação

1. Aplicar backend/migration_033_events.sql no banco do ambiente.
2. Publicar o backend e o painel. Conferir a configuração de e-mail antes de divulgar a inscrição.
3. Publicar o site com sua origem de API e chave correspondentes.
4. Criar um evento de ensaio. Publicar e percorrer, com uma caixa de testes, verificação, aprovação, ingresso, lembrete e check-in. Usar o painel por HTTPS para testar a câmera no celular.
5. Publicar o evento real no painel e conferir a página, a programação, o limite e a instrução de doação em um celular.

## No painel

- Em **Eventos**, criar o rascunho e preencher os dados antes de publicar. Os horários do formulário usam São Paulo. Habilitar a doação e configurar o mínimo por pessoa em kg ou itens. A condição de doação fica fixa após a primeira aprovação.
- Em **Inscrições**, conferir domínio corporativo, empresa e cargo e decidir sobre a solicitação. A aprovação ocupa a vaga e coloca na fila um e-mail com o link do ingresso e o QR Code em PNG. A coluna de envios distingue aceitação pelo SMTP, falha e resultado incerto. O painel permite reenviar o mesmo ingresso após uma falha ou resultado incerto. Verificar a caixa de destino antes de reenviar uma entrega incerta.
- O lembrete é programado para as **10h da véspera**, em São Paulo. Ele se destina a quem já estava aprovado e com confirmação aceita pelo SMTP até o horário. As confirmações posteriores já incluem toda a programação, o local, a orientação da doação e o link do ingresso. Quando o evento muda de dia, o lembrete segue a nova data e o histórico preserva os envios já feitos.
- Na entrada, abrir **Check-in** com uma conta administrativa individual. Escanear o QR ou buscar pelo nome ou e-mail. Conferir a doação, marcar **Doação recebida** e confirmar a entrada. O sistema exibe o horário registrado se o ingresso já tiver sido usado.
- Exportar com os filtros desejados. Para selecionar contatos que escolheram receber novidades, aplicar o filtro de preferência correspondente antes de baixar o CSV.

## Validação local

O teste SQL cria um contêiner PostgreSQL descartável e exercita a vaga concorrente, os dois operadores de check-in e o lembrete.

~~~powershell
node backend/tests/events-db.run.mjs
~~~

O teste de integração tests/events-postgrest.test.ts no backend usa um PostgREST local com o schema migrado, as funções expostas a service_role e a tabela de auditoria do Portal. Informar EVENTS_TEST_POSTGREST_URL e EVENTS_TEST_SERVICE_JWT do ambiente descartável. O teste usa inscrições sintéticas e transporte SMTP simulado. A suíte do site pode ser executada com npm run test:events no repositório innerworks-site.
