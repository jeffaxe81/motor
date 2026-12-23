import { createHash } from "node:crypto";
import { assertOutboxTenant, type InventoryOutboxEvent, type OutboxPublisher } from "../application/outbox.js";

const path = "/api/v1/inventory/outbox/events";
const maxBody = 2 * 1024 * 1024;
const maxAck = 4096;

function invalid(): never { throw new Error("Dispatch outbox delivery not confirmed"); }

export function dispatchOutboxOrigin(raw: string): string {
  try {
    const url = new URL(raw);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) ||
        !url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
    return url.origin;
  } catch { throw new Error("Invalid Dispatch outbox destination"); }
}

async function readAck(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) invalid();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxAck) invalid();
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks)));
  } finally {
    // Cancel an over-limit or incomplete body without waiting on the peer.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Dedicated token and fixed route; no blind 2xx ACK, redirects or fallback. */
export class DispatchOutboxPublisher implements OutboxPublisher {
  private readonly url: string;
  private readonly tenantId: string;
  private readonly token: string;
  constructor(options: { baseUrl: string; tenantId: string; token: string }) {
    assertOutboxTenant(options.tenantId);
    if (!/^[1-9][0-9]{0,15}$/.test(options.tenantId) || !/^[A-Za-z0-9_-]{43}$/.test(options.token))
      throw new Error("Invalid Dispatch outbox credential");
    this.url = dispatchOutboxOrigin(options.baseUrl) + path;
    this.tenantId = options.tenantId;
    this.token = options.token;
  }

  async publish(event: InventoryOutboxEvent, signal: AbortSignal): Promise<void> {
    try {
      signal.throwIfAborted();
      if (event.tenantId !== this.tenantId) invalid();
      const body = JSON.stringify(event);
      if (Buffer.byteLength(body) > maxBody) invalid();
      const bodySha256 = createHash("sha256").update(body).digest("hex");
      const response = await fetch(this.url, {
        method: "POST", redirect: "manual", signal,
        headers: {authorization:"Bearer " + this.token, "content-type":"application/json", accept:"application/json"},
        body,
      });
      if (response.status !== 200 || response.redirected ||
          !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
        void response.body?.cancel().catch(() => {});
        invalid();
      }
      const value = await readAck(response);
      signal.throwIfAborted();
      if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
      const ack = value as Record<string, unknown>;
      if (Object.keys(ack).length !== 6 || ack.ackVersion !== "1" || ack.receipt !== "durable" ||
          ack.tenantId !== event.tenantId || ack.eventId !== event.eventId || ack.bodySha256 !== bodySha256 ||
          typeof ack.status !== "string" || !["processed","duplicate","ignored"].includes(ack.status)) invalid();
    } catch { invalid(); }
  }
}
