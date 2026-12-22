# Retomada V1.0 — 22/12/2026

Base: `32b9bfe8d9b6ac8be2d667a837861bd233801f18` (M12 integrado, qualidade 34709857455 e reprodutibilidade 34709857445 concluídas com sucesso). Branch independente `integration/v1-finalization`; main e produção preservadas. O Motor é produto separado do AXE Dispatch. Homologação externa da integração não é impeditiva para entrega da V1.0 do Despacho.

## Correção de concorrência M10/M11

A leitura inicial podia não encontrar uma chave idempotente; o INSERT concorrente retorna o registro vencedor já existente. A camada de serviço não comparava conteúdo nesse caminho. Também comparava JSON de telemetria por serialização, sensível à ordenação de chaves JSONB.

Comparar o resultado persistido com escopo, chave e conteúdo imutável, inclusive após conflito concorrente. Usar igualdade estrutural para JSON de telemetria. Mesmo conteúdo retorna registro original, mesmo identificador com divergência retorna validation.invalid. Não alterar schema, contratos válidos, integração ou main.

Probe isolado Node 24 com os corpos exatos dos métodos e portas sintéticas de persistência: base 3/6 PASS, 3 FAIL; corrigido 6/6 PASS. Regressões Vitest adicionadas com repositório de memória e PostgreSQL; CI integral ainda PENDING na coleta. Habilitados os workflows existentes apenas na branch de integração para permitir homologação independente. Sem deploy ou banco produtivo.
