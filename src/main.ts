import { Pool, type QueryConfig } from "pg";
import { buildAssetApp, correlationIdFrom } from "./http/app.js";
import { AssetError } from "./domain/asset.js";
import { PostgresAssetRepository } from "./persistence/postgresAssetRepository.js";
import { parseServiceConfig, resolveServiceIdentity } from "./runtime/serviceConfig.js";

async function main(): Promise<void> {
  const config = parseServiceConfig(process.env);
  const pool = new Pool({ connectionString: config.databaseUrl, max: 10, connectionTimeoutMillis: 3000 });
  // An idle connection failure must not crash the service or expose connection details.
  pool.on("error", () => console.error("Inventory database idle connection failed"));
  const app = buildAssetApp({
    repository: new PostgresAssetRepository(pool),
    resolveContext: request => {
      const identity = resolveServiceIdentity(config, request.headers.authorization, request.raw.rawHeaders);
      if (!identity) throw new AssetError("authentication.required", "Authentication required", 401);
      return { ...identity, correlationId: correlationIdFrom(request) };
    },
    readiness: async () => {
      // Check required tables and SELECT privileges without retrieving data or running migrations.
      await pool.query({ text: `SELECT (SELECT 1 FROM assets LIMIT 0), (SELECT 1 FROM asset_audit_log LIMIT 0),
        (SELECT 1 FROM asset_versions LIMIT 0), (SELECT 1 FROM asset_event_outbox LIMIT 0),
        (SELECT 1 FROM asset_locations LIMIT 0), (SELECT 1 FROM asset_evidence LIMIT 0),
        (SELECT 1 FROM asset_inspections LIMIT 0), (SELECT 1 FROM asset_maintenance LIMIT 0),
        (SELECT 1 FROM asset_relations LIMIT 0), (SELECT 1 FROM asset_dispatch_references LIMIT 0),
        (SELECT 1 FROM asset_telemetry LIMIT 0)`, query_timeout: 3000 } as QueryConfig & { query_timeout: number });
    },
  });
  app.addHook("onClose", async () => { await pool.end(); });
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    // Bound shutdown even if a connection or in-flight request cannot finish.
    const deadline = setTimeout(() => process.exit(1), 10000);
    deadline.unref();
    try { await app.close(); } catch { process.exitCode = 1; }
    finally { clearTimeout(deadline); }
  };
  try {
    await app.listen({ host: config.host, port: config.port });
  } catch {
    await shutdown();
    throw new Error("Inventory service failed to listen");
  }
  process.once("SIGTERM", () => { void shutdown(); });
  process.once("SIGINT", () => { void shutdown(); });
  console.info("Inventory service listening");
}

void main().catch(() => {
  // Do not log raw environment/connection errors.
  console.error("Inventory service startup failed; verify configuration and listen address");
  process.exitCode = 1;
});
