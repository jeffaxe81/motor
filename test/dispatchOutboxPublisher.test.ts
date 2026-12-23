import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { DispatchOutboxPublisher } from "../src/adapters/dispatchOutboxPublisher.js";
import { parseDispatchOutboxConfig } from "../src/runtime/dispatchOutboxConfig.js";
import { OutboxWorker, type OutboxStore } from "../src/application/outbox.js";

const token = randomBytes(32).toString("base64url");
const event = {eventId:"evt-1",eventType:"asset.created",eventVersion:"1",tenantId:"22",assetId:"asset-1",assetVersion:1,
  correlationId:"corr-outbox-test",occurredAt:"2026-12-22T00:00:00.000Z",payload:{assetId:"asset-1",version:1}};
const ack = (body:string,status="processed") => ({ackVersion:"1",receipt:"durable",tenantId:event.tenantId,eventId:event.eventId,
  bodySha256:createHash("sha256").update(body).digest("hex"),status});
async function server(handler:(req:IncomingMessage,res:ServerResponse,body:string)=>void, fn:(baseUrl:string)=>Promise<void>) {
  const srv = createServer(async (req,res) => {
    let body=""; for await (const chunk of req) body+=chunk;
    handler(req,res,body);
  });
  await new Promise<void>(resolve=>srv.listen(0,"127.0.0.1",resolve));
  const addr=srv.address();
  if (!addr || typeof addr==="string") throw new Error();
  try { await fn("http://127.0.0.1:"+addr.port); }
  finally { srv.closeAllConnections(); await new Promise<void>(resolve=>srv.close(()=>resolve())); }
}
const make = (baseUrl:string)=>new DispatchOutboxPublisher({baseUrl,tenantId:event.tenantId,token});
const signal = () => AbortSignal.timeout(2000);
describe("authenticated Dispatch Outbox publisher",()=>{
  it("uses the immutable body and authenticates, accepts exact processed/duplicate/ignored receipts",async()=>{
    let calls=0;
    await server((req,res,body)=>{
      expect(req.url).toBe("/api/v1/inventory/outbox/events");
      expect(req.headers.authorization).toBe("Bearer "+token);
      expect(JSON.parse(body)).toEqual(event);
      res.setHeader("content-type","application/json");
      res.end(JSON.stringify(ack(body,["processed","duplicate","ignored"][calls++])));
    },async base=>{
      for(let i=0;i<3;i++) await make(base).publish(event,signal());
      await expect(make(base).publish({...event,tenantId:"23"},signal())).rejects.toThrow("not confirmed");
      expect(calls).toBe(3);
    });
  });
  it.each([401,403,409,422,503,202,204])("does not ACK HTTP %s",async status=>{
    await server((_req,res,body)=>{res.statusCode=status;res.setHeader("content-type","application/json");res.end(JSON.stringify(ack(body)));},
      async base=>{await expect(make(base).publish(event,signal())).rejects.toThrow("not confirmed");});
  });
  it.each([{}, {ackVersion:"0"}, {receipt:"volatile"}, {tenantId:"23"}, {eventId:"other"}, {bodySha256:"bad"}, {status:["processed"]}, {status:"accepted"}, {extra:true}])(
    "rejects invalid confirmation %#",async patch=>{
      await server((_req,res,body)=>{res.setHeader("content-type","application/json");res.end(JSON.stringify(Object.keys(patch).length?{...ack(body),...patch}:{}));},
        async base=>{await expect(make(base).publish(event,signal())).rejects.toThrow("not confirmed");});
    });
  it("does not follow redirects or accept oversized receipts",async()=>{
    let leaks=0;
    await server((_req,res)=>{leaks++;res.end();},async destination=>{
      await server((_req,res)=>{res.statusCode=307;res.setHeader("location",destination);res.end();},
        async base=>{await expect(make(base).publish(event,signal())).rejects.toThrow();});
    });
    expect(leaks).toBe(0);
    await server((_req,res)=>{res.setHeader("content-type","application/json");res.end(" ".repeat(5000));},
      async base=>{await expect(make(base).publish(event,signal())).rejects.toThrow();});
  });
  it("schedules retry after loss of the committed response and only ACKs the matching duplicate",async()=>{
    let calls=0;let acknowledged=0;let rescheduled=0;
    const store:OutboxStore={claim:async()=>({event,leaseToken:"lease",attemptCount:1}),
      acknowledge:async()=>{acknowledged++;return true;},reschedule:async()=>{rescheduled++;return true;}};
    await server((_req,res,body)=>{
      if(calls++===0){res.destroy(); return;}
      res.setHeader("content-type","application/json");res.end(JSON.stringify(ack(body,"duplicate")));
    },async base=>{
      const worker=new OutboxWorker(store,make(base),{tenantId:"22"});
      expect(await worker.runOnce()).toBe("retry_scheduled");
      expect(acknowledged).toBe(0);expect(rescheduled).toBe(1);
      expect(await worker.runOnce()).toBe("published");
      expect(acknowledged).toBe(1);
    });
  });
  it("requires explicit laboratory opt-in and rejects remote plaintext destinations",()=>{
    const config={INVENTORY_OUTBOX_DISPATCH_ENABLED:"true",INVENTORY_OUTBOX_DATABASE_URL:"postgres://u:p@127.0.0.1/asset_inventory_test",
      INVENTORY_OUTBOX_DISPATCH_TENANT_ID:"22",INVENTORY_OUTBOX_DISPATCH_TOKEN:token,INVENTORY_OUTBOX_DISPATCH_BASE_URL:"https://dispatch.invalid"};
    expect(parseDispatchOutboxConfig(config).tenantId).toBe("22");
    expect(()=>parseDispatchOutboxConfig({...config,NODE_ENV:"production"})).toThrow();
    expect(()=>parseDispatchOutboxConfig({...config,INVENTORY_OUTBOX_DISPATCH_ENABLED:"false"})).toThrow();
    expect(()=>parseDispatchOutboxConfig({...config,INVENTORY_OUTBOX_DATABASE_URL:"postgres://u:p@127.0.0.1/production"})).toThrow();
    expect(()=>parseDispatchOutboxConfig({...config,INVENTORY_OUTBOX_DISPATCH_BASE_URL:"http://dispatch.invalid"})).toThrow();
  });
});
