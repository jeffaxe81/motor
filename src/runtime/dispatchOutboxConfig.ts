import { dispatchOutboxOrigin } from "../adapters/dispatchOutboxPublisher.js";

/** Separate, explicit laboratory runner. No automatic worker in the REST service. */
export function parseDispatchOutboxConfig(env: NodeJS.ProcessEnv) {
  if (env.INVENTORY_OUTBOX_DISPATCH_ENABLED !== "true" || env.NODE_ENV === "production")
    throw new Error("Dispatch outbox worker is disabled outside explicitly enabled homologation");
  const databaseUrl = env.INVENTORY_OUTBOX_DATABASE_URL ?? "";
  try {
    const db = new URL(databaseUrl);
    if (!["postgres:","postgresql:"].includes(db.protocol) || !["127.0.0.1","[::1]"].includes(db.hostname) ||
        !["/asset_inventory_test","/asset_inventory_homologation"].includes(db.pathname) || db.search || db.hash) throw new Error();
  } catch { throw new Error("Dispatch outbox requires a dedicated local Motor homologation database"); }
  const tenantId = env.INVENTORY_OUTBOX_DISPATCH_TENANT_ID ?? "";
  const token = env.INVENTORY_OUTBOX_DISPATCH_TOKEN ?? "";
  if (!/^[1-9][0-9]{0,15}$/.test(tenantId) || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new Error("Invalid Dispatch outbox credential");
  return { databaseUrl, tenantId, token, baseUrl: dispatchOutboxOrigin(env.INVENTORY_OUTBOX_DISPATCH_BASE_URL ?? "") };
}
