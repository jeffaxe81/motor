import type { FastifyRequest } from "fastify";
import { AssetError, type AssetRequestContext } from "../domain/asset.js";
import { correlationIdFrom } from "../http/app.js";
import { resolveServiceIdentity, type ServiceConfig } from "./serviceConfig.js";

/** The tenant assertion is a consistency check, never a source of identity or grants. */
export function resolveStandaloneContext(config: ServiceConfig, request: FastifyRequest): AssetRequestContext {
  const raw = request.raw.rawHeaders;
  const identity = resolveServiceIdentity(config, request.headers.authorization, raw);
  if (!identity) throw new AssetError("authentication.required", "Authentication required", 401);
  let count = 0;
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i]?.toLowerCase() === "x-inventory-expected-tenant") count++;
  }
  const expected = request.headers["x-inventory-expected-tenant"];
  if (count !== 0 && (count !== 1 || typeof expected !== "string" || expected !== identity.tenantId)) {
    throw new AssetError("authorization.tenant_mismatch", "Tenant assertion rejected", 403);
  }
  return { ...identity, correlationId: correlationIdFrom(request) };
}
