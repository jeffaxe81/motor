# Execução independente do Motor de Inventário — V1.0

O Motor permanece um backend REST independente; não contém frontend nem lê ou grava no banco do Despacho. Não há criação automática de schema, deploy ou concessão automática de permissões.

## Configuração

- `DATABASE_URL`: URL PostgreSQL dedicada, fornecida pelo gerenciador de segredos do ambiente. Utilize TLS validado quando o banco estiver fora do host.
- `INVENTORY_HOST`: padrão `127.0.0.1`; opções explícitas `::1`, `0.0.0.0` ou `::`. Não exponha a porta diretamente à internet.
- `INVENTORY_PORT`: padrão `8080`.
- `INVENTORY_CLIENTS_JSON`: lista JSON (1 a 100) de objetos com `tokenSha256` (64 caracteres hexadecimais minúsculos), `tenantId`, `userId` (identidade de serviço para auditoria), `permissions` (uma ou ambas de `assets:read`, `assets:write`). Cada hash deve ser único.

Gere uma credencial de 32 bytes aleatórios em um ambiente seguro: `node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'`. Armazene o token em cofre do backend hospedeiro; configure apenas o SHA-256 desse token (texto UTF-8) no Inventário. Nunca o coloque em aplicativos móveis, JavaScript entregue ao navegador, histórico de comandos ou logs. A autenticação usa `Authorization: Bearer TOKEN` e ignora headers de identidade e permissões. Crie credenciais distintas para cada tenant e serviço; para rotação, configure temporariamente o digest antigo e o novo e depois remova o antigo reiniciando o serviço.

O contexto representa a identidade da aplicação chamadora, não o usuário final; auditoria individual/federação requer um mecanismo de identidade delegado aprovado. Em produção, preceda o serviço de proxy HTTPS com limites de requisições e controles de rede. Nenhuma autorização de tenant vem de dados fornecidos pelo usuário final.

## Operação

- `pnpm build && pnpm start` após configurar as variáveis e aplicar as migrations fora do processo.
- `GET /health/live`: 200, responde sem autenticação e sem dados operacionais.
- `GET /health/ready`: 200 quando a verificação de conexão e tabelas passa; 503 nos demais casos, sem detalhes internos. Não verifica migrations coluna a coluna nem privilégios de escrita.
- `GET /api/v1/assets`: requer token válido e permissão de leitura. Acesso de outro tenant deve retornar 404 para ativos específicos.
- `X-Correlation-Id`: opcional (8–160 caracteres ASCII alfanuméricos ou _.:-); ausente/inválido resulta em UUID gerado pelo serviço.
- Encerramento por SIGINT/SIGTERM: fecha o servidor, aguarda requisições e encerra o pool; ultrapassar 10s resulta em saída não zero.

## Critérios de aceite restantes

Validar instalação congelada, check/build, testes Vitest e integração real com PostgreSQL descartável; testar readiness com banco indisponível e schema incompleto, acesso com dois tenants, negativas de credencial e permissão, parada/reinicialização. Validar HTTPS, segredos, rotação e limites no ambiente selecionado antes de considerar produção.
