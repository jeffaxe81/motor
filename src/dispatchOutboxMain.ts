import { Pool } from "pg";
import { OutboxWorker } from "./application/outbox.js";
import { DispatchOutboxPublisher } from "./adapters/dispatchOutboxPublisher.js";
import { PostgresOutboxStore } from "./persistence/postgresOutboxStore.js";
import { parseDispatchOutboxConfig } from "./runtime/dispatchOutboxConfig.js";

async function main() {
  const config = parseDispatchOutboxConfig(process.env);
  const publisher = new DispatchOutboxPublisher(config);
  const pool = new Pool({connectionString:config.databaseUrl,max:2,connectionTimeoutMillis:3000,statement_timeout:5000});
  pool.on("error", () => console.error("Dispatch outbox idle database connection failed"));
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const worker = new OutboxWorker(new PostgresOutboxStore(pool), publisher, {
      tenantId: config.tenantId,
      onResult: result => { if (result !== "idle") console.info("Dispatch outbox:", result); },
    });
    await worker.run(controller.signal);
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await pool.end();
  }
}
void main().catch(() => {
  console.error("Dispatch outbox worker startup or shutdown failed");
  process.exitCode = 1;
});
