import type { Asset, AssetAuditEntry } from "../domain/asset.js";

/** Reject internally inconsistent mutation commands before writing any state or side effects. */
export function assertAssetMutation(asset: Asset, audit: AssetAuditEntry, expected: {
  tenantId: string; assetId: string; version: number; action: AssetAuditEntry["action"];
}): void {
  if (!Number.isSafeInteger(expected.version) || expected.version < 1 ||
      asset.id !== expected.assetId || asset.tenantId !== expected.tenantId ||
      asset.version !== expected.version || audit.assetId !== expected.assetId ||
      audit.tenantId !== expected.tenantId || audit.version !== expected.version ||
      audit.action !== expected.action || audit.actorUserId !== asset.updatedBy) {
    throw new Error("Inconsistent asset mutation");
  }
}
