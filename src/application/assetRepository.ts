import type {
  Asset,
  AssetAuditEntry,
  AssetBounds,
  AssetDispatchReference,
  AssetEvidence,
  AssetInspection,
  AssetLocation,
  AssetMaintenance,
  AssetRelation,
  AssetSearchInput,
  AssetSearchResult,
  AssetTelemetry,
  AssetVersionSnapshot,
  InventoryIndicators,
} from "../domain/asset.js";

export type AssetUpdateResult =
  | { status: "updated"; asset: Asset }
  | { status: "not_found" }
  | { status: "version_conflict" }
  | { status: "code_conflict" };

export interface AssetRepository {
  findById(tenantId: string, assetId: string): Promise<Asset | null>;
  findByCode(tenantId: string, code: string): Promise<Asset | null>;
  search(tenantId: string, input: AssetSearchInput): Promise<AssetSearchResult>;
  /** Optional aggregate optimized for a single consistent snapshot. */
  inventoryIndicators?(tenantId: string): Promise<InventoryIndicators>;
  listHistory(tenantId: string, assetId: string): Promise<AssetVersionSnapshot[]>;
  addEvidence(evidence: AssetEvidence): Promise<AssetEvidence>;
  listEvidence(tenantId: string, assetId: string): Promise<AssetEvidence[]>;
  addInspection(inspection: AssetInspection): Promise<AssetInspection>;
  listInspections(tenantId: string, assetId: string): Promise<AssetInspection[]>;
  addMaintenance(record: AssetMaintenance): Promise<AssetMaintenance>;
  listMaintenance(tenantId: string, assetId: string): Promise<AssetMaintenance[]>;
  addRelation(relation: AssetRelation): Promise<AssetRelation>;
  listRelations(tenantId: string, assetId: string): Promise<AssetRelation[]>;
  addDispatchReference(reference: AssetDispatchReference): Promise<AssetDispatchReference>;
  findDispatchReferenceByIdempotencyKey(tenantId: string, assetId: string, idempotencyKey: string): Promise<AssetDispatchReference | null>;
  listDispatchReferences(tenantId: string, assetId: string): Promise<AssetDispatchReference[]>;
  addTelemetry(record: AssetTelemetry): Promise<AssetTelemetry>;
  findTelemetryByEventId(tenantId: string, assetId: string, eventId: string): Promise<AssetTelemetry | null>;
  listTelemetry(tenantId: string, assetId: string): Promise<AssetTelemetry[]>;
  setLocation(location: AssetLocation): Promise<AssetLocation>;
  findLocation(tenantId: string, assetId: string): Promise<AssetLocation | null>;
  findLocationsByBounds(tenantId: string, bounds: AssetBounds): Promise<AssetLocation[]>;
  create(asset: Asset, audit: AssetAuditEntry): Promise<Asset>;
  update(tenantId: string, assetId: string, expectedVersion: number, nextAsset: Asset, audit: AssetAuditEntry): Promise<AssetUpdateResult>;
}
