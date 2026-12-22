import { describe, expect, it, vi } from "vitest";
import { AssetService } from "../src/application/assetService.js";
import { InMemoryAssetRepository } from "../src/adapters/inMemoryAssetRepository.js";
import { assertAssetMutation } from "../src/application/assetMutationInvariant.js";
import { isPostgresUniqueConstraint } from "../src/persistence/postgresErrors.js";

const context = (tenantId = "tenant-a") => ({ tenantId, userId: "writer", correlationId: "corr-transaction-01", permissions: ["assets:read", "assets:write"] });
const registration = { code: "A-1", name: "Asset", assetType: "sensor", status: "active", technicalData: { a: { x: 1, y: 2 }, b: [1, 2] } };

describe("transactional inventory consistency", () => {
  it("rejects a future version even if another write advances the row before persistence", async () => {
    const repo = new InMemoryAssetRepository();
    const service = new AssetService(repo);
    const asset = await service.create(context(), registration);
    const original = repo.findById.bind(repo);
    vi.spyOn(repo, "findById").mockImplementationOnce(async (tenant, id) => {
      const stale = await original(tenant, id);
      await service.update(context(), id, { expectedVersion: 1, status: "maintenance" });
      return stale;
    });
    await expect(service.update(context(), asset.id, { expectedVersion: 2, name: "must not overwrite" })).rejects.toMatchObject({ code: "asset.version_conflict", httpStatus: 409 });
    const persisted = await service.get(context(), asset.id);
    expect(persisted).toMatchObject({ version: 2, status: "maintenance", name: "Asset" });
    expect((await service.history(context(), asset.id)).map(row => row.version)).toEqual([1, 2]);
    expect((await repo.listAudit("tenant-a", asset.id)).map(row => row.version)).toEqual([1, 2]);
  });

  it("rejects internally inconsistent mutations before repository writes", async () => {
    const repo = new InMemoryAssetRepository();
    const service = new AssetService(repo);
    const asset = await service.create(context(), registration);
    const audit = (await repo.listAudit("tenant-a", asset.id))[0]!;
    expect(() => assertAssetMutation(asset, { ...audit, tenantId: "tenant-b" }, { tenantId: asset.tenantId, assetId: asset.id, version: 1, action: "created" })).toThrow();
    await expect(repo.update(asset.tenantId, asset.id, 1, { ...asset, name: "bad" }, { ...audit, action: "updated", version: 2 })).rejects.toThrow("Inconsistent asset mutation");
    expect(await service.get(context(), asset.id)).toEqual(asset);
    expect(await repo.listAudit(asset.tenantId, asset.id)).toHaveLength(1);
  });

  it("compares JSON objects structurally while preserving array order", async () => {
    const repo = new InMemoryAssetRepository();
    const service = new AssetService(repo);
    const asset = await service.create(context(), registration);
    await service.update(context(), asset.id, { expectedVersion: 1, technicalData: { b: [1, 2], a: { y: 2, x: 1 } } });
    expect((await service.compare(context(), asset.id, 1, 2)).changes).toEqual([]);
    await service.update(context(), asset.id, { expectedVersion: 2, technicalData: { b: [2, 1], a: { y: 2, x: 1 } } });
    expect((await service.compare(context(), asset.id, 2, 3)).changes.map(change => change.field)).toEqual(["technicalData"]);
  });

  it("counts arbitrary status strings as own properties and isolates tenants", async () => {
    const repo = new InMemoryAssetRepository();
    const service = new AssetService(repo);
    for (const [i, status] of ["__proto__", "constructor", "constructor", "toString"].entries()) {
      await service.create(context(), { ...registration, code: "A-" + i, status });
    }
    await service.create(context("tenant-b"), { ...registration, status: "constructor" });
    const result = await service.inventoryIndicators(context());
    expect(result.totalAssets).toBe(4);
    expect(Object.hasOwn(result.assetsByStatus, "__proto__")).toBe(true);
    expect(result.assetsByStatus["__proto__"]).toBe(1);
    expect(result.assetsByStatus["constructor"]).toBe(2);
    expect(result.assetsByStatus["toString"]).toBe(1);
    expect((await service.inventoryIndicators(context("tenant-b"))).totalAssets).toBe(1);
    expect((await service.inventoryIndicators(context("empty"))).assetsByStatus).toEqual({});
    await expect(service.inventoryIndicators({ ...context(), permissions: ["assets:write"] })).rejects.toMatchObject({ code: "authorization.forbidden" });
  });
});

describe("PostgreSQL SQLSTATE normalization", () => {
  const constraint = "assets_tenant_code_unique";
  const unique = { code: "23505", constraint };
  it("recognizes the driver SQLSTATE directly or through nested causes", () => {
    expect(isPostgresUniqueConstraint(unique, constraint)).toBe(true);
    expect(isPostgresUniqueConstraint(new Error("query failed", { cause: new Error("driver failed", { cause: unique }) }), constraint)).toBe(true);
  });
  it("never translates unrelated errors or traverses cycles indefinitely", () => {
    const cycle: { cause?: unknown } = {}; cycle.cause = cycle;
    for (const error of [null, new Error("23505"), { code: "23503", constraint }, { code: "23505", constraint: "other" }, cycle]) {
      expect(isPostgresUniqueConstraint(error, constraint)).toBe(false);
    }
  });
});
