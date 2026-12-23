# Retomada V1.0 — 22/12/2026

Base: `32b9bfe8d9b6ac8be2d667a837861bd233801f18` (M12 integrado, qualidade 34709857455 e reprodutibilidade 34709857445 concluídas com sucesso). Branch independente `integration/v1-finalization`; main e produção preservadas. O Motor é produto separado do AXE Dispatch. Homologação externa da integração não é impeditiva para entrega da V1.0 do Despacho.

## Correção de concorrência M10/M11

A leitura inicial podia não encontrar uma chave idempotente; o INSERT concorrente retorna o registro vencedor já existente. A camada de serviço não comparava conteúdo nesse caminho. Também comparava JSON de telemetria por serialização, sensível à ordenação de chaves JSONB.

Comparar o resultado persistido com escopo, chave e conteúdo imutável, inclusive após conflito concorrente. Usar igualdade estrutural para JSON de telemetria. Mesmo conteúdo retorna registro original, mesmo identificador com divergência retorna validation.invalid. Não alterar schema, contratos válidos, integração ou main.

Probe isolado Node 24 com os corpos exatos dos métodos e portas sintéticas de persistência: base 3/6 PASS, 3 FAIL; corrigido 6/6 PASS. Regressões Vitest adicionadas com repositório de memória e PostgreSQL; CI integral ainda PENDING na coleta. Habilitados os workflows existentes apenas na branch de integração para permitir homologação independente. Sem deploy ou banco produtivo.

## Execução independente do serviço REST

Base `44f072c6fa3e966ffc26fd5aef5081ce550ce433`. Implementado entrypoint standalone com PostgreSQL, configuração obrigatória de credenciais de máquina segregadas por tenant e permissões, health/readiness sem exposição de detalhes internos, correlação e encerramento controlado. Nenhuma migração/deploy automáticos. Runbook: [standalone-service.md](standalone-service.md).

Probe isolado em Node 24: 14/14 PASS (configuração inválida/ausente, duplicidade, porta, identidade, permissões e isolamento da credencial, headers não confiados). Checagem sintática Node dos quatro arquivos TS novos/alterados: PASS antes do ajuste da consulta de readiness; revalidação da sintaxe do entrypoint realizada após ajuste. Instalação congelada offline não executável (ERR_PNPM_NO_OFFLINE_META): build, check, Vitest e PostgreSQL real pendentes. Workflows anteriores 51046070665 e 51046070691 concluídos com failure, sem etapas reportadas e logs indisponíveis; causa não comprovada. Nenhuma alteração no Despacho, main ou produção.

## Consistência transacional do Inventário

Base `64c4968b65731b89cec5f061e9de10b2dee500da`. Corrigidos: (1) conflito de versão futura que podia aproveitar avanço concorrente após leitura antiga; (2) validação defensiva de identidade, versão e auditoria antes da escrita em ambos os adaptadores; (3) comparação estrutural de dados técnicos JSON; (4) indicadores com chaves especiais e leitura agregada, sem paginação/N+1 no PostgreSQL, em um único snapshot por consulta e sem cruzamento de tenants. Mantido o contrato HTTP; a porta de agregação é opcional para adaptadores externos. Adaptadores customizados que não implementam essa porta mantêm o fallback paginado, sem garantia de snapshot. Normalização SQLSTATE 23505 percorre causas encapsuladas e exige o nome exato da constraint de código por tenant; demais falhas não são convertidas em conflito.

Probe independente Node 24 executando os métodos do serviço e adaptador em memória com parsers sintéticos para entradas válidas: baseline 0/4, corrigido 4/4 PASS; helper SQLSTATE 6/6 PASS (direto, causas, constraint/estado não correspondentes e ciclo). Transformação sintática TypeScript dos dez arquivos de código/teste: PASS. Adicionadas regressões Vitest e PostgreSQL usando schema descartável, inclusive injeção de falha no outbox e nova tentativa após rollback. Suíte integral, build e execução com PostgreSQL real ainda pendentes. Os workflows 51069688131 e 51069688130 falharam antes de retornar etapas; downloads dos logs retornaram 404. Não foi comprovada a causa. Nenhum deploy, migration produtiva ou alteração no Despacho.

Próxima prioridade: entrega confiável do outbox, recuperação após interrupção e confirmação do destino/contrato de entrega. Um consumidor idempotente continua necessário para publicação pelo menos uma vez.

## Entrega recuperável do Outbox

Base `1bafed23312dca45be4a76856fafec295a544058`. Adicionados worker e adapter PostgreSQL de entrega pelo menos uma vez, migração aditiva separada do estado de eventos, claim com SKIP LOCKED, lease/token, confirmação atômica, retry exponencial limitado, deduplicação por eventId contratual, ordenação por ativo e isolamento por tenant. O destino deve implementar `OutboxPublisher` com confirmação durável; não foi escolhido nem habilitado destino externo. Runbook: [outbox-delivery.md](outbox-delivery.md).

Probe Node 24 executando o worker real com portas sintéticas: 12/12 PASS (idle, parada, ack, timeout, atraso exponencial limitado, falha transitória, lease perdido, confirmação ambígua e isolamento). Transformação sintática dos seis arquivos TypeScript: PASS. Acrescentados testes Vitest e PostgreSQL em schema descartável para disputa de claim, expiração, ordem e rollback da confirmação. PostgreSQL real, build e suíte completa PENDING. Workflows 51091542159 e 51091542479 terminaram em failure, etapas não retornadas e logs 404; causa não comprovada. Nenhuma migration, entrega externa, deploy ou mudança no Despacho/main.

## Desbloqueio do gate de segurança

Base `393b1afc4b213a84fce490abcec2c0893000bf2c`. Reprodutibilidade [51093639129](https://github.com/jeffaxe81/motor/actions/runs/51093639129): SUCCESS. Qualidade [51093639167](https://github.com/jeffaxe81/motor/actions/runs/51093639167): FAILURE na etapa `pnpm security:check`; o log identifica GHSA-mrhx-c7xc-m3w5 (alta), Zod 4.6.2 e versão corrigida >= 4.6.6. TypeScript, testes e build foram ignorados após a falha. Atualizados exclusivamente o requisito mínimo de Zod e a resolução/integridade do lockfile para 4.6.6, com pnpm 10.15.1. Gate de auditoria preservado; validação integral exigida no novo SHA, com PostgreSQL efêmero. Main, Despacho e produção permanecem intactos; nenhum deploy/migration/grant real. NO-GO até evidências de homologação.

## Isolamento das suítes PostgreSQL

Base `72838c91db84c35d8190748b54f4061d2ec7141f`: reprodutibilidade [51101479137](https://github.com/jeffaxe81/motor/actions/runs/51101479137) SUCCESS; qualidade [51101479116](https://github.com/jeffaxe81/motor/actions/runs/51101479116) passou auditoria e TypeScript, encontrou 103/107 testes aprovados. As quatro falhas M3/M6/M7/M8 ocorreram no setup (SQLSTATE 2BP01, tabelas de testes anteriores com FKs dependentes de `assets`), não nos fluxos do produto. As nove suítes legadas compartilhavam o schema e removiam tabelas diretamente. Cada caso passa a criar namespace aleatório com `search_path` verificado, aplicar suas migrations existentes e remover exclusivamente o namespace que criou; nova regressão verifica independência e limpeza entre dois fixtures. Não alterados código de produção, migrations ou contratos. Gate permanece condicionado à nova execução integral em PostgreSQL efêmero.


## Segurança residual, transporte HTTP e prova integrada da V1.0

Baseline `ca2ee7c6669bad0bf830583c30ebeceffd17a710`: [Qualidade 51102144070](https://github.com/jeffaxe81/motor/actions/runs/51102144070) e [Reprodutibilidade 51102144078](https://github.com/jeffaxe81/motor/actions/runs/51102144078) SUCCESS, 108/108 testes. A auditoria de produção encontrou 14 alertas (9 moderados/5 baixos), nos pacotes Fastify, fast-uri e semver. Atualização dirigida pelo gerenciador de dependências: Fastify 5.12.6, fast-uri 3.1.9/4.2.4 e semver 7.8.6, com resolução compatível das outras dependências da árvore Fastify. Instalação congelada e auditoria local `pnpm audit --prod --audit-level low` PASS, nenhum alerta conhecido encontrado. O limiar alto da CI não foi reduzido.

O parser do Fastify rejeitava JSON inválido/vazio, tamanho excedido e media type não suportado, mas o handler do Inventário os convertia incorretamente em HTTP 500. Regressão RED: 4/5 falhas; GREEN: 5/5, incluindo mascaramento de exceções inesperadas. Respostas 400/413/415 usam envelope correlacionado e mensagens fixas, sem expor detalhes; contratos de sucesso permanecem. Check, build e 90 testes locais PASS (23 PostgreSQL pulados localmente).

Adicionada etapa CI `test:standalone` após build, com teste do processo compilado em loopback e PostgreSQL efêmero, schema próprio, todos os SQL existentes, dois tenants, leitura negada, rotação, restart e Outbox com receptor sintético persistente e deduplicação. Sem CI verde de novo SHA ainda não há aceite; ver [runbook independente](standalone-service.md). Sem destino real, frontend, mudança no Despacho, deploy, migração produtiva ou release final. Main preservada; NO-GO.

## Integração REST autenticada com AXE Despacho (22/12 BRT)

Base `7dc18a08d226ad3710303233df42b37e52c4eeef`; preservada a ancestral `ca2ee7c6669bad0bf830583c30ebeceffd17a710`. Candidato Motor [09ad6b5](https://github.com/jeffaxe81/motor/commit/09ad6b572aa530de2e576ecf37d6edee819cb67f), Central [db57f95](https://github.com/jeffaxe81/dispatch/commit/db57f956351bb9c74685e051d093e001584b41c5). O cliente anterior não enviava credencial Bearer exigida pelo Motor; headers de identidade não autenticavam. A Central passou a selecionar credencial exclusiva da organização ativa (RBAC existente), HTTPS remoto, sem fallback. Motor verifica `X-Inventory-Expected-Tenant` antes de qualquer operação autenticada, sem atribuir identidade pelo header. O vínculo continua idempotente; auditoria do Motor representa a conta de serviço, e não o operador individual.

CI Motor [Qualidade 51209336131](https://github.com/jeffaxe81/motor/actions/runs/51209336131) e [Reprodutibilidade 51209336129](https://github.com/jeffaxe81/motor/actions/runs/51209336129) SUCCESS. Logs: 42/42 arquivos, 113/113 testes, nenhum alerta conhecido na auditoria, TypeScript/build e prova do processo HTTP com PostgreSQL efêmero (inclui bloqueio de vínculo quando o tenant asserted não coincide). Prova entre o cliente Central e servidor Fastify compilado do Motor em HTTP loopback, credenciais geradas em memória e repositório em memória: busca, detalhe, localização, referência/replay, isolamento, credencial trocada sem escrita, permissão, identidade de serviço, correlação e negação do cliente legado PASS. Central 136/136 testes existentes e novos de Inventário, TypeScript e verificação de segurança locais PASS; [CI 51209427421](https://github.com/jeffaxe81/dispatch/actions/runs/51209427421) em execução na coleta.

Não ativados endpoints/credenciais reais, Mobile, integração de bancos, entrega externa de Outbox nem publicação V1.0. Homologação independente com HTTPS, dois bancos reais e o harness externo atualizado para credenciais distintas, aceite e destino de Outbox continuam pendentes. NO_GO. Main/produção preservadas.
