import { randomUUID } from "node:crypto";
import Fastify, { type FastifyRequest } from "fastify";
import { AssetService, type AssetServiceDependencies } from "../application/assetService.js";
import type { AssetRepository } from "../application/assetRepository.js";
import { AssetError, validationError, type AssetRequestContext } from "../domain/asset.js";

export type AssetContextResolver = (request: FastifyRequest) => AssetRequestContext | Promise<AssetRequestContext>;
export interface BuildAssetAppOptions { repository: AssetRepository; resolveContext: AssetContextResolver; serviceDependencies?: AssetServiceDependencies; readiness?: () => Promise<void>; }
export function correlationIdFrom(request: FastifyRequest): string {
  const header = request.headers["x-correlation-id"];
  const raw = request.raw.rawHeaders;
  let count = 0;
  for (let i = 0; i < raw.length; i += 2) if (raw[i]?.toLowerCase() === "x-correlation-id") count++;
  return count === 1 && typeof header === "string" && /^[A-Za-z0-9_.:-]{8,160}$/.test(header) ? header : request.id;
}

export function buildAssetApp(options: BuildAssetAppOptions) {
  const app = Fastify({ logger: false, genReqId: () => randomUUID(), requestIdHeader: false });
  const service = new AssetService(options.repository, options.serviceDependencies);
  app.setErrorHandler((error, request, reply) => {
    const correlationId = correlationIdFrom(request);
    // Fastify rejects these inputs before routing. Preserve their client-error
    // status without disclosing raw parser messages or arbitrary error details.
    const codes = Fastify.errorCodes;
    let clientError: AssetError | undefined;
    if (error instanceof AssetError) clientError = error;
    else if (error instanceof codes.FST_ERR_CTP_INVALID_JSON_BODY ||
        error instanceof codes.FST_ERR_CTP_EMPTY_JSON_BODY ||
        error instanceof codes.FST_ERR_CTP_INVALID_CONTENT_LENGTH) clientError = validationError();
    else if (error instanceof codes.FST_ERR_CTP_BODY_TOO_LARGE) clientError = new AssetError("validation.payload_too_large", "Request body is too large", 413);
    else if (error instanceof codes.FST_ERR_CTP_INVALID_MEDIA_TYPE) clientError = new AssetError("validation.unsupported_media_type", "Unsupported media type", 415);
    if (clientError) {
      if (clientError.httpStatus === 401) reply.header("www-authenticate", "Bearer");
      return reply.status(clientError.httpStatus).send({ envelopeVersion: "1", correlationId, error: { code: clientError.code, message: clientError.message, retryable: false } });
    }
    request.log.error({ err: error, correlationId }, "Unhandled asset API error");
    return reply.status(500).send({ envelopeVersion: "1", correlationId, error: { code: "internal.error", message: "Internal server error", retryable: false } });
  });
  if (options.readiness) {
    const check = options.readiness;
    app.get("/health/live", async (_request, reply) => reply.header("cache-control", "no-store").send({ status: "ok" }));
    app.get("/health/ready", async (_request, reply) => {
      reply.header("cache-control", "no-store");
      try { await check(); return reply.send({ status: "ready" }); }
      catch { return reply.status(503).send({ status: "unavailable" }); }
    });
  }
  app.get("/api/v1/inventory/indicators", async request => { const context = await options.resolveContext(request); return service.inventoryIndicators(context); });
  app.post("/api/v1/assets", async (request, reply) => { const context = await options.resolveContext(request); const asset = await service.create(context, request.body); return reply.status(201).send(asset); });
  app.get("/api/v1/assets", async request => { const context = await options.resolveContext(request); return service.search(context, request.query); });
  app.get("/api/v1/assets/map", async request => { const context = await options.resolveContext(request); const query = request.query as Record<string, string | undefined>; return service.searchByBounds(context, { minLatitude: Number(query.minLatitude), maxLatitude: Number(query.maxLatitude), minLongitude: Number(query.minLongitude), maxLongitude: Number(query.maxLongitude) }); });
  app.get("/api/v1/assets/:id/timeline", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.timeline(context, id); });
  app.get("/api/v1/assets/:id/evidence", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.listEvidence(context, id); });
  app.post("/api/v1/assets/:id/evidence", async (request, reply) => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return reply.status(201).send(await service.addEvidence(context, id, request.body)); });
  app.get("/api/v1/assets/:id/inspections", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.listInspections(context, id); });
  app.post("/api/v1/assets/:id/inspections", async (request, reply) => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return reply.status(201).send(await service.recordInspection(context, id, request.body)); });
  app.get("/api/v1/assets/:id/maintenance", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.listMaintenance(context, id); });
  app.post("/api/v1/assets/:id/maintenance", async (request, reply) => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return reply.status(201).send(await service.recordMaintenance(context, id, request.body)); });
  app.get("/api/v1/assets/:id/relations", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.listRelatedAssets(context, id); });
  app.post("/api/v1/assets/:id/relations", async (request, reply) => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return reply.status(201).send(await service.linkAsset(context, id, request.body)); });
  app.get("/api/v1/assets/:id/dispatch-references", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.listDispatchReferences(context, id); });
  app.post("/api/v1/assets/:id/dispatch-references", async (request, reply) => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return reply.status(201).send(await service.linkDispatchReference(context, id, request.body)); });
  app.get("/api/v1/assets/:id/telemetry", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.listTelemetry(context, id); });
  app.post("/api/v1/assets/:id/telemetry", async (request, reply) => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return reply.status(201).send(await service.recordTelemetry(context, id, request.body)); });
  app.get("/api/v1/assets/:id/history", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.history(context, id); });
  app.get("/api/v1/assets/:id/compare", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; const { fromVersion, toVersion } = request.query as { fromVersion?: string; toVersion?: string }; return service.compare(context, id, Number(fromVersion), Number(toVersion)); });
  app.get("/api/v1/assets/:id/location", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.getLocation(context, id); });
  app.put("/api/v1/assets/:id/location", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.setLocation(context, id, request.body); });
  app.get("/api/v1/assets/:id", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.get(context, id); });
  app.patch("/api/v1/assets/:id", async request => { const context = await options.resolveContext(request); const { id } = request.params as { id: string }; return service.update(context, id, request.body); });
  return app;
}