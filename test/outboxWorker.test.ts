import { describe, expect, it, vi } from "vitest";
import { OutboxWorker, type OutboxClaim, type OutboxStore, type OutboxPublisher } from "../src/application/outbox.js";

const event={eventId:"asset:tenant-a:1:v1:asset.created",eventType:"asset.created",eventVersion:"1",tenantId:"tenant-a",
  assetId:"00000000-0000-4000-8000-000000000001",assetVersion:1,correlationId:"corr-outbox",occurredAt:"2026-12-22T00:00:00.000Z",payload:{value:1}};
const leaseToken="00000000-0000-4000-8000-000000000001";
const claim=(attemptCount=1):OutboxClaim=>({event:structuredClone(event),leaseToken,attemptCount});
function fixture() {
  const store={claim:vi.fn<OutboxStore["claim"]>().mockResolvedValue(claim()),
    acknowledge:vi.fn<OutboxStore["acknowledge"]>().mockResolvedValue(true),
    reschedule:vi.fn<OutboxStore["reschedule"]>().mockResolvedValue(true)};
  const publisher={publish:vi.fn<OutboxPublisher["publish"]>().mockResolvedValue(undefined)};
  const worker=new OutboxWorker(store,publisher,{tenantId:"tenant-a",publishTimeoutMs:10,leaseMs:2000,baseRetryMs:100,maxRetryMs:500,pollMs:5});
  return {store,publisher,worker};
}
describe("outbox delivery worker",()=>{
  it("does not publish an empty claim or start after stop",async()=>{
    const {store,publisher,worker}=fixture(); store.claim.mockResolvedValueOnce(null);
    expect(await worker.runOnce()).toBe("idle");
    const stop=new AbortController();stop.abort();
    expect(await worker.runOnce(stop.signal)).toBe("stopped");
    expect(store.claim).toHaveBeenCalledTimes(1);
    expect(publisher.publish).not.toHaveBeenCalled();
  });
  it("acknowledges only after confirmed publication and keeps the event identifier stable",async()=>{
    const {store,publisher,worker}=fixture();
    publisher.publish.mockImplementation(async received=>{expect(store.acknowledge).not.toHaveBeenCalled();expect(received.eventId).toBe(event.eventId);received.payload.value=99;});
    const owned=claim();store.claim.mockResolvedValueOnce(owned);
    expect(await worker.runOnce()).toBe("published");
    expect(owned.event.payload.value).toBe(1);
    expect(store.claim).toHaveBeenCalledWith("tenant-a",2000);
    expect(store.acknowledge).toHaveBeenCalledWith("tenant-a",event.eventId,leaseToken);
    expect(store.reschedule).not.toHaveBeenCalled();
  });
  it("uses bounded exponential retry without confirming failed events",async()=>{
    const {store,publisher,worker}=fixture();
    publisher.publish.mockRejectedValue(new Error("private destination details"));
    store.claim.mockResolvedValueOnce(claim(1)).mockResolvedValueOnce(claim(2)).mockResolvedValueOnce(claim(1000));
    for(let i=0;i<3;i++)expect(await worker.runOnce()).toBe("retry_scheduled");
    expect(store.reschedule.mock.calls.map(x=>x[3])).toEqual([100,200,500]);
    expect(store.acknowledge).not.toHaveBeenCalled();
  });
  it("times out even when a transport ignores cancellation and never acknowledges the late result",async()=>{
    const {store,publisher,worker}=fixture();let finish:()=>void=()=>{};
    let sentSignal:AbortSignal|undefined;
    publisher.publish.mockImplementation((_event,signal)=>{sentSignal=signal;return new Promise<void>(resolve=>{finish=resolve;});});
    expect(await worker.runOnce()).toBe("retry_scheduled");
    expect(sentSignal?.aborted).toBe(true);
    finish();await Promise.resolve();
    expect(store.acknowledge).not.toHaveBeenCalled();
  });
  it("reschedules a claim when shutdown interrupts publication",async()=>{
    const {store,publisher,worker}=fixture();const stop=new AbortController();
    publisher.publish.mockImplementation(()=>{stop.abort();return new Promise<void>(()=>{});});
    expect(await worker.runOnce(stop.signal)).toBe("retry_scheduled");
    expect(store.acknowledge).not.toHaveBeenCalled();
  });
  it("does not release an ambiguously committed acknowledgment",async()=>{
    const {store,publisher,worker}=fixture();
    store.acknowledge.mockRejectedValueOnce(new Error("connection lost"));
    await expect(worker.runOnce()).rejects.toThrow();
    expect(store.reschedule).not.toHaveBeenCalled();
    store.claim.mockResolvedValueOnce(claim(2));
    expect(await worker.runOnce()).toBe("published");
    expect(publisher.publish.mock.calls.map(x=>x[0].eventId)).toEqual([event.eventId,event.eventId]);
  });
  it("reports stale receipts and rejects a foreign-tenant claim",async()=>{
    const {store,publisher,worker}=fixture();
    store.acknowledge.mockResolvedValueOnce(false);
    expect(await worker.runOnce()).toBe("lease_lost");
    publisher.publish.mockRejectedValueOnce(new Error("failed"));
    store.reschedule.mockResolvedValueOnce(false);
    expect(await worker.runOnce()).toBe("lease_lost");
    store.claim.mockResolvedValueOnce({...claim(),event:{...event,tenantId:"tenant-b"}});
    await expect(worker.runOnce()).rejects.toThrow("Invalid outbox claim");
    expect(publisher.publish).toHaveBeenCalledTimes(2);
  });
  it("rejects invalid timing and tenant config",()=>{
    const {store,publisher}=fixture();
    expect(()=>new OutboxWorker(store,publisher,{tenantId:""})).toThrow();
    expect(()=>new OutboxWorker(store,publisher,{tenantId:"tenant-a",leaseMs:1000,publishTimeoutMs:1000})).toThrow();
    expect(()=>new OutboxWorker(store,publisher,{tenantId:"tenant-a",baseRetryMs:200,maxRetryMs:100})).toThrow();
  });
  it("continues after a transient store failure then stops on signal",async()=>{
    const {store,publisher}=fixture();const stop=new AbortController();
    store.claim.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(claim());
    const observed:string[]=[];
    const worker=new OutboxWorker(store,publisher,{tenantId:"tenant-a",pollMs:5,onResult:status=>{observed.push(status);if(status==="published")stop.abort();}});
    await worker.run(stop.signal);
    expect(observed).toEqual(["store_error","published"]);
  });
});
