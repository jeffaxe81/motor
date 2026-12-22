import { describe, expect, it } from "vitest";
import { AssetService } from "../src/application/assetService.js";
import { InMemoryAssetRepository } from "../src/adapters/inMemoryAssetRepository.js";

const context={tenantId:"tenant-a",userId:"user-race",correlationId:"corr-race-0001",permissions:["assets:read","assets:write"]};
const link={referenceType:"occurrence",referenceId:"occ-1",source:"dispatch",idempotencyKey:"same-key"};
const telemetry={eventId:"evt-race",eventVersion:"1",eventType:"temperature.alert",occurredAt:"2026-09-12T17:00:00.000Z",source:"iot",relevant:true,payload:{b:2,a:{x:1,y:2}}};
async function setup(){
  let id=0;
  const repository=new InMemoryAssetRepository();
  const service=new AssetService(repository,{generateId:()=>`a0000000-0000-4000-8000-${String(++id).padStart(12,"0")}`});
  const asset=await service.create(context,{code:"RACE",name:"Sensor",assetType:"sensor",status:"ativo",technicalData:{}});
  return {service,asset};
}
function assertConflict(results:PromiseSettledResult<unknown>[]){
  expect(results.filter(result=>result.status==="fulfilled")).toHaveLength(1);
  const rejected=results.find(result=>result.status==="rejected");
  expect(rejected).toMatchObject({status:"rejected",reason:{code:"validation.invalid"}});
}
describe("concurrent immutable reference and telemetry receipts",()=>{
  it("rejects a concurrent mismatched reference for the same key",async()=>{
    const {service,asset}=await setup();
    assertConflict(await Promise.allSettled([service.linkDispatchReference(context,asset.id,link),service.linkDispatchReference(context,asset.id,{...link,referenceId:"occ-2"})]));
    expect(await service.listDispatchReferences(context,asset.id)).toHaveLength(1);
  });
  it("returns the same reference for simultaneous identical requests",async()=>{
    const {service,asset}=await setup();
    const [a,b]=await Promise.all([service.linkDispatchReference(context,asset.id,link),service.linkDispatchReference(context,asset.id,link)]);
    expect(a.id).toBe(b.id);
    expect(await service.listDispatchReferences(context,asset.id)).toHaveLength(1);
  });
  it("rejects a concurrent mismatched telemetry envelope for the same event",async()=>{
    const {service,asset}=await setup();
    assertConflict(await Promise.allSettled([service.recordTelemetry(context,asset.id,telemetry),service.recordTelemetry(context,asset.id,{...telemetry,payload:{b:99}})]));
    expect(await service.listTelemetry(context,asset.id)).toHaveLength(1);
  });
  it("accepts equivalent JSON objects regardless of nested key order",async()=>{
    const {service,asset}=await setup();
    const [a,b]=await Promise.all([service.recordTelemetry(context,asset.id,telemetry),service.recordTelemetry(context,asset.id,telemetry)]);
    expect(a.id).toBe(b.id);
    const replay=await service.recordTelemetry(context,asset.id,{...telemetry,payload:{a:{y:2,x:1},b:2}});
    expect(replay.id).toBe(a.id);
    expect(await service.listTelemetry(context,asset.id)).toHaveLength(1);
    await expect(service.recordTelemetry(context,asset.id,{...telemetry,payload:{a:{y:3,x:1},b:2}})).rejects.toMatchObject({code:"validation.invalid"});
  });
});
