import { describe, expect, it, vi } from "vitest";
import { buildAssetApp } from "../src/http/app.js";
import { InMemoryAssetRepository } from "../src/adapters/inMemoryAssetRepository.js";

const context = { tenantId: "tenant-a", userId: "writer", correlationId: "corr-http-parser", permissions: ["assets:read", "assets:write"] };

describe("HTTP transport validation", () => {
  it.each([
    { name: "invalid JSON", type: "application/json", body: "{", status: 400, code: "validation.invalid" },
    { name: "empty JSON", type: "application/json", body: "", status: 400, code: "validation.invalid" },
    { name: "unsupported content type", type: "application/octet-stream", body: "data", status: 415, code: "validation.unsupported_media_type" },
    { name: "oversized body", type: "application/json", body: JSON.stringify({ value: "x".repeat(1_100_000) }), status: 413, code: "validation.payload_too_large" },
  ])("rejects $name without reaching the service or exposing parser internals", async ({ type, body, status, code }) => {
    const resolveContext = vi.fn(() => context);
    const app = buildAssetApp({ repository: new InMemoryAssetRepository(), resolveContext });
    try {
      const response = await app.inject({ method: "POST", url: "/api/v1/assets", headers: { "content-type": type, "x-correlation-id": context.correlationId }, payload: body });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toMatchObject({ envelopeVersion: "1", correlationId: context.correlationId, error: { code, retryable: false } });
      expect(resolveContext).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("still shields unknown exceptions from the client", async () => {
    const app = buildAssetApp({ repository: new InMemoryAssetRepository(), resolveContext: () => { throw new Error("private database detail"); } });
    try {
      const response = await app.inject({ method: "GET", url: "/api/v1/assets" });
      expect(response.statusCode).toBe(500);
      expect(response.json().error).toEqual({ code: "internal.error", message: "Internal server error", retryable: false });
    } finally { await app.close(); }
  });
});
