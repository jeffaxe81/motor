# Execução independente do Motor de Inventário — V1.0

O Motor permanece um backend REST independente; não contém frontend nem lê ou grava no banco do Despacho. Não há criação automática de schema, deploy ou concessão automática de permissões.

## Configuração

- `DATABASE_URL`: URL PostgreSQL dedicada, fornecida pelo gerenciador de segredos do ambiente. Utilize TLS validado quando o banco estiver fora do host.
- `INVENTORY_HOST`: padrão `127.0.0.1`; opções explícitas `::1`, `0.0.0.0` ou `::`. Não exponha a porta diretamente à internet.
- `INVENTORY_PORT`: padrão `8080`.
- `INVENTORY_CLIENTS_JSON`: lista JSON (1 a 100) de objetos com `tokenSha256` (64 caracteres hexadecimais minúsculos), `tenantId`, `userId` (identidade de serviço para auditoria), `permissions` (uma ou ambas de `assets:read`, `assets:write`). Cada hash deve ser único.

Gere uma credencial de 32 bytes aleatórios em um ambiente seguro: `node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'`. Armazene o token em cofre do backend hospedeiro; configure apenas o SHA-256 desse token (texto UTF-8) no Inventário. Nunca o coloque em aplicativos móveis, JavaScript entregue ao navegador, histórico de comandos ou logs. A autenticação usa `Authorization: Bearer TOKEN` e ignora headers de identidade e permissões como fontes de autorização. O cliente Despacho envia adicionalmente `X-Inventory-Expected-Tenant`: se presente, deve ocorrer exatamente uma vez e coincidir com o tenant autenticado; caso contrário a requisição retorna 403 antes de consultar ou modificar dados. Essa asserção não autentica nem concede permissões. Crie credenciais distintas para cada tenant e serviço; para rotação, configure temporariamente o digest antigo e o novo e depois remova o antigo reiniciando o serviço.

O contexto representa a identidade da aplicação chamadora, não o usuário final; auditoria individual/federação requer um mecanismo de identidade delegado aprovado. Em produção, preceda o serviço de proxy HTTPS com limites de requisições e controles de rede. Nenhuma autorização de tenant vem de dados fornecidos pelo usuário final.

## Operação

- `pnpm build && pnpm start` após configurar as variáveis e aplicar as migrations fora do processo.
- `GET /health/live`: 200, responde sem autenticação e sem dados operacionais.
- `GET /health/ready`: 200 quando a verificação de conexão e tabelas passa; 503 nos demais casos, sem detalhes internos. Não verifica migrations coluna a coluna nem privilégios de escrita.
- `GET /api/v1/assets`: requer token válido e permissão de leitura. Acesso de outro tenant deve retornar 404 para ativos específicos.
- `X-Correlation-Id`: opcional (8–160 caracteres ASCII alfanuméricos ou _.:-); ausente/inválido resulta em UUID gerado pelo serviço.
- Encerramento por SIGINT/SIGTERM: fecha o servidor, aguarda requisições e encerra o pool; ultrapassar 10s resulta em saída não zero.

## Homologação técnica independente

O workflow Qualidade executa instalação congelada, auditoria, TypeScript, Vitest, build e a prova do serviço compilado (processo Node, HTTP pela interface loopback e PostgreSQL efêmero). Para reproduzir somente em um PostgreSQL descartável local dedicado chamado `asset_inventory_test`:

1. Execute `pnpm install --frozen-lockfile` e `pnpm build`.
2. Configure explicitamente `INVENTORY_SMOKE_DATABASE_URL` com a URL do banco de TESTE em `127.0.0.1` (sem opções de conexão), nunca a URL de produção.
3. Execute `pnpm test:standalone`. O teste cria namespace aleatório isolado, aplica as migrations nele, valida `search_path` e remove somente esse namespace, mesmo em caso de falha. Não executa nenhum destino real de Outbox.

A prova cobre readiness 503/200 com schema incompleto/completo e conexão indisponível, tokens e permissões de dois tenants, spoofing de headers, concorrência otimista, SIGTERM/restart, persistência, rotação de credencial e retry/deduplicação de Outbox com receptor sintético durável. A etapa deve terminar com sucesso no SHA candidato.

## Critérios de aceite restantes

Após comprovar a CI no candidato: homologar no ambiente independente selecionado (infraestrutura, HTTPS, segredos/rotação, autorização, limites, observabilidade, backup/restore e rollback); validar o destino real e seu contrato de confirmação do Outbox. A prova efêmera não substitui homologação operacional, aceite humano ou autorização de produção. NO-GO: nenhuma promoção, tag final, deploy, grant ou migration real automática.
