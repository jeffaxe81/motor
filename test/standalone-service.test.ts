import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseServiceConfig, resolveServiceIdentity } from "../src/runtime/serviceConfig.js";
import { buildAssetApp } from "../src/http/app.js";
import { resolveStandaloneContext } from "../src/runtime/serviceContext.js";
import { InMemoryAssetRepository } from "../src/adapters/inMemoryAssetRepository.js";

const a = "A".repeat(43);
const b = "B".repeat(43);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const clients = [
  { tokenSha256: digest(a), tenantId: "tenant-a", userId: "host-a", permissions: ["assets:read", "assets:write"] },
  { tokenSha256: digest(b), tenantId: "tenant-b", userId: "host-b", permissions: ["assets:read"] },
];
const env = { DATABASE_URL: "postgres://user:password@localhost/inventory", INVENTORY_CLIENTS_JSON: JSON.stringify(clients) };

describe("independent inventory service", () => {
  it("fails closed on missing, duplicate or invalid credentials and binds loopback by default", () => {
    expect(() => parseServiceConfig({ DATABASE_URL: env.DATABASE_URL })).toThrow();
    expect(() => parseServiceConfig({ ...env, INVENTORY_CLIENTS_JSON: JSON.stringify([clients[0], clients[0]]) })).toThrow();
    expect(() => parseServiceConfig({ ...env, INVENTORY_CLIENTS_JSON: JSON.stringify([{ ...clients[0], permissions: ["admin"] }]) })).toThrow();
    expect(() => parseServiceConfig({ ...env, INVENTORY_PORT: "65536" })).toThrow();
    expect(parseServiceConfig(env)).toMatchObject({ host: "127.0.0.1", port: 8080 });
  });

  it("resolves only configured machine identities", () => {
    const config = parseServiceConfig(env);
    expect(resolveServiceIdentity(config, undefined, [])).toBeNull();
    expect(resolveServiceIdentity(config, "Bearer " + "C".repeat(43), ["Authorization", "Bearer " + "C".repeat(43)])).toBeNull();
    expect(resolveServiceIdentity(config, "Bearer " + a + ", Bearer " + b, ["Authorization", "Bearer " + a, "authorization", "Bearer " + b])).toBeNull();
    expect(resolveServiceIdentity(config, "Bearer " + a, ["Authorization", "Bearer " + a, "authorization", "Bearer " + b])).toBeNull();
    expect(resolveServiceIdentity(config, "Bearer " + a, ["authorization", "Bearer " + a])).toEqual({ tenantId: "tenant-a", userId: "host-a", permissions: ["assets:read", "assets:write"] });
  });

  it("isolates tenant and permissions; provides readiness without leaking errors", async () => {
    const config = parseServiceConfig(env);
    let available = true;
    const app = buildAssetApp({
      repository: new InMemoryAssetRepository(),
      resolveContext: request => resolveStandaloneContext(config, request),
      readiness: async () => { if (!available) throw new Error("sensitive connection detail"); },
    });
    try {
      expect((await app.inject({ method: "GET", url: "/health/live" })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url: "/health/ready" })).statusCode).toBe(200);
      available = false;
      const failed = await app.inject({ method: "GET", url: "/health/ready" });
      expect(failed.statusCode).toBe(503);
      expect(failed.json()).toEqual({ status: "unavailable" });
      expect((await app.inject({ method: "GET", url: "/api/v1/assets", headers: { "x-tenant-id": "tenant-a" } })).statusCode).toBe(401);
      const created = await app.inject({ method: "POST", url: "/api/v1/assets", headers: { authorization: "Bearer " + a }, payload: { code: "A-1", name: "Sensor", assetType: "sensor", status: "active", technicalData: {} } });
      expect(created.statusCode).toBe(201);
      const id = created.json().id;
      const other = { authorization: "Bearer " + b, "x-tenant-id": "tenant-a", "x-permissions": "assets:write" };
      expect((await app.inject({ method: "GET", url: "/api/v1/assets/" + id, headers: other })).statusCode).toBe(404);
      expect((await app.inject({ method: "POST", url: "/api/v1/assets", headers: other, payload: { code: "B-1", name: "Sensor", assetType: "sensor", status: "active", technicalData: {} } })).statusCode).toBe(403);
      const assertion = { authorization: "Bearer " + a, "x-inventory-expected-tenant": "tenant-b" };
      const link = { referenceType: "occurrence", referenceId: "OCC-1", source: "dispatch", idempotencyKey: "tenant-a:occurrence:OCC-1" };
      expect((await app.inject({ method: "POST", url: "/api/v1/assets/" + id + "/dispatch-references", headers: assertion, payload: link })).statusCode).toBe(403);
      expect((await app.inject({ method: "GET", url: "/api/v1/assets/" + id + "/dispatch-references", headers: { authorization: "Bearer " + a } })).json()).toEqual([]);
      expect((await app.inject({ method: "GET", url: "/api/v1/assets", headers: { ...assertion, "x-inventory-expected-tenant": ["tenant-a", "tenant-a"] } })).statusCode).toBe(403);
      expect((await app.inject({ method: "POST", url: "/api/v1/assets/" + id + "/dispatch-references", headers: { ...assertion, "x-inventory-expected-tenant": "tenant-a" }, payload: link })).statusCode).toBe(201);
      const denied = await app.inject({ method: "GET", url: "/api/v1/assets", headers: { "x-correlation-id": "x" } });
      expect(denied.json().correlationId).toMatch(/^[a-f0-9-]{36}$/);
    } finally { await app.close(); }
  });
});
