import { setTimeout as sleep } from "node:timers/promises";

export interface InventoryOutboxEvent {
  eventId: string;
  eventType: string;
  eventVersion: string;
  tenantId: string;
  assetId: string;
  assetVersion: number;
  correlationId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}
export interface OutboxClaim {
  event: InventoryOutboxEvent;
  leaseToken: string;
  attemptCount: number;
}
export interface OutboxStore {
  claim(tenantId: string, leaseMs: number): Promise<OutboxClaim | null>;
  acknowledge(tenantId: string, eventId: string, leaseToken: string): Promise<boolean>;
  reschedule(tenantId: string, eventId: string, leaseToken: string, delayMs: number): Promise<boolean>;
}
/** Resolve only after the configured destination has acknowledged durable receipt.
 * Consumers must deduplicate by eventId; delivery is at least once, not exactly once.
 */
export interface OutboxPublisher {
  publish(event: InventoryOutboxEvent, signal: AbortSignal): Promise<void>;
}
export type OutboxRunResult = "idle" | "published" | "retry_scheduled" | "lease_lost" | "stopped";
export interface OutboxWorkerOptions {
  tenantId: string;
  leaseMs?: number;
  publishTimeoutMs?: number;
  baseRetryMs?: number;
  maxRetryMs?: number;
  pollMs?: number;
  onResult?: (result: OutboxRunResult | "store_error") => void;
}

export function assertOutboxTenant(value: string): void {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Invalid outbox tenant");
  }
}
export function assertOutboxDuration(value: number, max = 3_600_000): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error("Invalid outbox duration");
}

export class OutboxWorker {
  private readonly tenantId: string;
  private readonly leaseMs: number;
  private readonly publishTimeoutMs: number;
  private readonly baseRetryMs: number;
  private readonly maxRetryMs: number;
  private readonly pollMs: number;
  private readonly onResult: OutboxWorkerOptions["onResult"];

  constructor(private readonly store: OutboxStore, private readonly publisher: OutboxPublisher, options: OutboxWorkerOptions) {
    assertOutboxTenant(options.tenantId);
    this.tenantId = options.tenantId;
    this.leaseMs = options.leaseMs ?? 30_000;
    this.publishTimeoutMs = options.publishTimeoutMs ?? 10_000;
    this.baseRetryMs = options.baseRetryMs ?? 1000;
    this.maxRetryMs = options.maxRetryMs ?? 300_000;
    this.pollMs = options.pollMs ?? 1000;
    this.onResult = options.onResult;
    for (const value of [this.leaseMs, this.publishTimeoutMs, this.baseRetryMs, this.maxRetryMs, this.pollMs]) assertOutboxDuration(value);
    if (this.leaseMs < this.publishTimeoutMs + 1000 || this.maxRetryMs < this.baseRetryMs) throw new Error("Invalid outbox timing configuration");
  }

  async runOnce(signal?: AbortSignal): Promise<OutboxRunResult> {
    if (signal?.aborted) return "stopped";
    const claim = await this.store.claim(this.tenantId, this.leaseMs);
    if (!claim) return "idle";
    const { event, leaseToken, attemptCount } = claim;
    if (event.tenantId !== this.tenantId || !Number.isSafeInteger(attemptCount) || attemptCount < 1) {
      // Never publish or acknowledge a malformed/out-of-scope claim.
      throw new Error("Invalid outbox claim");
    }
    const eventId = event.eventId;
    try {
      await this.publishWithDeadline(structuredClone(event), signal);
    } catch {
      const delay = Math.min(this.maxRetryMs, this.baseRetryMs * 2 ** Math.min(30, attemptCount - 1));
      return await this.store.reschedule(this.tenantId, eventId, leaseToken, delay) ? "retry_scheduled" : "lease_lost";
    }
    // If acknowledgment fails or its response is lost, let the DB lease expire.
    // Do not reschedule based on an ambiguous commit; a later claim uses the same eventId.
    return await this.store.acknowledge(this.tenantId, eventId, leaseToken) ? "published" : "lease_lost";
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let result: OutboxRunResult | "store_error";
      try { result = await this.runOnce(signal); }
      catch { result = "store_error"; }
      this.onResult?.(result);
      if (signal.aborted) return;
      if (result !== "published") {
        try { await sleep(this.pollMs, undefined, { signal }); }
        catch (error) { if (!signal.aborted) throw error; }
      }
    }
  }

  private async publishWithDeadline(event: InventoryOutboxEvent, stop?: AbortSignal): Promise<void> {
    const controller = new AbortController();
    const onStop = () => controller.abort();
    stop?.addEventListener("abort", onStop, { once: true });
    if (stop?.aborted) controller.abort();
    const timer = setTimeout(() => controller.abort(), this.publishTimeoutMs);
    let onAbort: () => void = () => {};
    const cancellation = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error("Outbox publication canceled or timed out"));
      controller.signal.addEventListener("abort", onAbort, { once: true });
      if (controller.signal.aborted) onAbort();
    });
    // Attach both promises immediately. A transport that completes after cancellation
    // cannot cause an acknowledgment, and its eventual rejection is observed.
    const publication = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return this.publisher.publish(event, controller.signal);
    });
    try { await Promise.race([publication, cancellation]); }
    finally {
      clearTimeout(timer);
      stop?.removeEventListener("abort", onStop);
      controller.signal.removeEventListener("abort", onAbort);
    }
  }
}
