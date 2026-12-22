# Outbox persistente — entrega pelo menos uma vez

## Escopo

As versões de cadastro/atualização produzem `asset.created` e `asset.updated` no `asset_event_outbox`, na mesma transação de ativo, auditoria e histórico. O worker utiliza exatamente esse envelope e identificador imutável. Os demais eventos da timeline (telemetria, evidências, manutenção etc.) não são automaticamente publicados por este lote.

A migração `drizzle/0009_v1_outbox_delivery.sql` acrescenta somente a tabela de estado de entrega, com referência ao evento existente. Eventos anteriores permanecem intactos. A reserva, expiração, contador de tentativas e prazo da nova tentativa ficam no banco. Não há transmissão automática, mudança do banco do Despacho, grants ou aplicação de migrations na inicialização.

## Integração explícita

1. Homologue a migração em PostgreSQL descartável antes da autorização de produção.
2. Provisione uma instância de `OutboxWorker` por tenant e destino autorizado, utilizando `PostgresOutboxStore` com conexão dedicada ao próprio Inventário e um `OutboxPublisher` implementado pelo integrador.
3. O publisher deve retornar sucesso somente após confirmação durável de recebimento, usar o `eventId` como chave idempotente, ter timeout e respeitar o AbortSignal. Use transporte autenticado e cifrado; não derive destino de payload ou headers do usuário.
4. Supervisione o loop `await worker.run(signal)` e interrompa-o com AbortController. Para integração com outro scheduler, use `runOnce(signal)`. Configure timeouts de conexão/statement do pool e registre somente o resultado operacional, sem payload ou credenciais.

Exemplo de composição (o publisher e o tenant devem vir da configuração aprovada, não de parâmetros REST):

```ts
import { OutboxWorker, PostgresOutboxStore } from "./dist/index.js";

const worker = new OutboxWorker(new PostgresOutboxStore(pool), publisher, {
  tenantId: configuredTenant,
  leaseMs: 30_000,
  publishTimeoutMs: 10_000,
  baseRetryMs: 1000,
  maxRetryMs: 300_000,
  pollMs: 1000,
  onResult: status => metrics.record(status),
});
await worker.run(stopController.signal);
```

As variáveis `pool`, `publisher`, `configuredTenant`, `metrics` e `stopController` são componentes do hospedeiro do worker. O módulo compilado exporta as interfaces; não há destino configurado nem worker iniciado pelo `pnpm start`. Use o módulo compilado/exportado em uma implantação local ou pacote interno.

## Garantias e limites

- Uma reserva por evento com bloqueio concorrente, expiração no relógio do PostgreSQL e token de posse. Uma confirmação ou reagendamento de uma reserva vencida/substituída não altera o evento.
- Após confirmação do transporte, `published_at` e a liberação da reserva são gravados atomicamente. Uma queda entre o envio e essa confirmação pode gerar reentrega com o mesmo `eventId`; o consumidor deve deduplicar. Não é exatamente uma vez.
- Falhas de transporte recebem backoff exponencial limitado; não há descarte automático. A versão seguinte do mesmo ativo permanece bloqueada até a anterior ser confirmada, sem bloquear outros ativos. Monitore eventos antigos e número de tentativas.
- Um tenant tem uma fila de publicação compartilhada por seus workers e um marcador global de entrega de cada evento. Para vários destinos independentes do mesmo tenant, é necessária uma camada de fanout/broker durável com confirmações por destino; não configure dois destinos diferentes competindo pela mesma fila.
- A publicação contém os dados técnicos e identificação do tenant já presentes no envelope. Restrinja os destinos a serviços autorizados e use privilégios mínimos. Não logue conteúdo dos eventos ou detalhes internos do erro.
- O timeout local deixa de confirmar uma entrega tardia, mas não consegue forçar um transporte que ignore cancelamento a interromper o I/O. O publisher deve cooperar com a interrupção.

## Critérios de aceite

Homologar migração/rollback transacional em schema descartável, concorrência de múltiplos workers, recuperação de lease vencida, ordem por ativo, retry, isolamento por tenant, falha de confirmação e deduplicação do destino. A migração é aditiva; não remover a tabela de estado de entrega durante operação, pois isso perde reservas e histórico de tentativas. Desabilitar os workers antes de qualquer reversão autorizada.
