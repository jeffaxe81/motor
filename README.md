# Axesistemas — Motor de Ativos / Inventário

Produto separado do Sistema de Despacho, responsável pelo cadastro, prontuário técnico e histórico auditável de ativos.

## Arquitetura

- banco próprio;
- integração com o Despacho somente por REST versionado e eventos versionados;
- isolamento obrigatório por tenant;
- autenticação, autorização, auditoria, correlação e idempotência nos contratos críticos;
- nenhuma gravação SQL cruzada entre produtos.

## Roadmap atual

- M0 — Fundação, contratos e isolamento: concluída no repositório `jeffaxe81/dispatch` como contrato de integração;
- M1 a M12 — Cadastro, histórico, geolocalização, busca, timeline, evidências, inspeções, manutenção, relações, referências, telemetria e indicadores: implementados; homologação V1.0 independente em andamento.

## Stack inicial

Node.js 24, TypeScript, Fastify, Zod, PostgreSQL com Drizzle ORM e Vitest.

Nenhuma migration real, deploy ou grant produtivo é executado automaticamente.

## Serviço HTTP independente (sem frontend)

1. Instale as dependências com `pnpm install --frozen-lockfile` e compile com `pnpm build` (Node.js 24).
2. Provisione o PostgreSQL e as migrations existentes separadamente, com acesso dedicado ao Inventário.
3. Configure `DATABASE_URL`, `INVENTORY_CLIENTS_JSON` e, opcionalmente, `INVENTORY_HOST` / `INVENTORY_PORT` conforme o runbook [V1.0](docs/operations/standalone-service.md). Não use segredos no Git.
4. Execute `pnpm start`. Por padrão escuta somente em 127.0.0.1:8080. O backend hospedeiro chama `/api/v1/...` com credencial de serviço e mantém seu próprio frontend.

`/health/live` indica que o processo responde; `/health/ready` verifica conectividade e disponibilidade das tabelas sem retornar dados. A prontidão não substitui a homologação completa.

## Publicação de eventos

O worker Outbox possui reserva persistente, reenvio e confirmação atômica. A [operação de entrega](docs/operations/outbox-delivery.md) exige migração explícita e um publisher autorizado por tenant. Não há transmissão externa habilitada por padrão.
