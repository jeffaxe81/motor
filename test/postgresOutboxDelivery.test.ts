import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AssetService } from "../src/application/assetService.js";
import { PostgresAssetRepository } from "../src/persistence/postgresAssetRepository.js";
import { PostgresOutboxStore } from "../src/persistence/postgresOutboxStore.js";

const url=process.env.DATABASE_URL;
const migrations=["0000_m1_assets.sql","0001_m2_asset_history.sql","0009_v1_outbox_delivery.sql"];
let admin:Pool|undefined, pool:Pool|undefined, schema:string|undefined;
const ctx=(tenantId="tenant-a")=>({tenantId,userId:"writer",correlationId:"corr-postgres-outbox",permissions:["assets:read","assets:write"]});
const registration={code:"O-1",name:"Sensor",assetType:"sensor",status:"active",technicalData:{}};
const suite=url?describe:describe.skip;

suite("durable PostgreSQL outbox delivery",()=>{
  beforeEach(async()=>{
    if(!url)throw new Error("Test database required");
    schema="inventory_outbox_test_"+randomUUID().replaceAll("-","");
    admin=new Pool({connectionString:url});
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool=new Pool({connectionString:url,options:`-c search_path=${schema}`});
    const namespace=await pool.query("SELECT current_schema() AS name");
    if(namespace.rows[0]?.name!==schema)throw new Error("Refusing migrations outside the temporary schema");
    for(const migration of migrations)await pool.query(await fs.readFile(path.resolve(process.cwd(),"drizzle",migration),"utf8"));
  });
  afterEach(async()=>{
    try { if(pool)await pool.end(); }
    finally { try { if(admin&&schema)await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { if(admin)await admin.end(); pool=undefined;admin=undefined;schema=undefined; } }
  });
  const subject=()=>({service:new AssetService(new PostgresAssetRepository(pool!)),store:new PostgresOutboxStore(pool!)});

  it("claims an event once in a worker race and does not cross tenants",async()=>{
    const {service,store}=subject();await service.create(ctx(),registration);
    await service.create(ctx("tenant-b"),registration);
    const claims=(await Promise.all(Array.from({length:12},()=>store.claim("tenant-a",60_000)))).filter(value=>value!==null);
    expect(claims).toHaveLength(1);
    const claim=claims[0]!;
    expect(claim.event.tenantId).toBe("tenant-a");
    expect(await store.acknowledge("tenant-b",claim.event.eventId,claim.leaseToken)).toBe(false);
    expect(await store.reschedule("tenant-b",claim.event.eventId,claim.leaseToken,100)).toBe(false);
    expect(await store.acknowledge("tenant-a",claim.event.eventId,claim.leaseToken)).toBe(true);
    expect(await store.acknowledge("tenant-a",claim.event.eventId,claim.leaseToken)).toBe(false);
    expect(await store.claim("tenant-a",60_000)).toBeNull();
    expect((await store.claim("tenant-b",60_000))?.event.tenantId).toBe("tenant-b");
  });

  it("reclaims an expired lease using the same event id and fences the previous owner",async()=>{
    const {service,store}=subject();await service.create(ctx(),registration);
    const first=(await store.claim("tenant-a",60_000))!;
    await pool!.query("UPDATE asset_event_outbox_delivery SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE lease_token=$1",[first.leaseToken]);
    const again=(await new PostgresOutboxStore(pool!).claim("tenant-a",60_000))!;
    expect(again.event.eventId).toBe(first.event.eventId);
    expect(again.leaseToken).not.toBe(first.leaseToken);
    expect(again.attemptCount).toBe(2);
    expect(await store.acknowledge("tenant-a",first.event.eventId,first.leaseToken)).toBe(false);
    expect(await store.reschedule("tenant-a",first.event.eventId,first.leaseToken,100)).toBe(false);
    expect(await store.acknowledge("tenant-a",again.event.eventId,again.leaseToken)).toBe(true);
    expect(await store.claim("tenant-a",60_000)).toBeNull();
  });

  it("preserves asset-version order through failure and delayed retry",async()=>{
    const {service,store}=subject();
    const asset=await service.create(ctx(),registration);
    await service.update(ctx(),asset.id,{expectedVersion:1,status:"maintenance"});
    const first=(await store.claim("tenant-a",60_000))!;
    expect(first.event.assetVersion).toBe(1);
    expect(await store.claim("tenant-a",60_000)).toBeNull();
    expect(await store.reschedule("tenant-a",first.event.eventId,first.leaseToken,60_000)).toBe(true);
    expect(await store.claim("tenant-a",60_000)).toBeNull();
    await pool!.query("UPDATE asset_event_outbox_delivery SET next_attempt_at=clock_timestamp()-interval '1 second'");
    const retry=(await store.claim("tenant-a",60_000))!;
    expect(retry.event.eventId).toBe(first.event.eventId);
    expect(retry.attemptCount).toBe(2);
    expect(await store.acknowledge("tenant-a",retry.event.eventId,retry.leaseToken)).toBe(true);
    const second=(await store.claim("tenant-a",60_000))!;
    expect(second.event.assetVersion).toBe(2);
    expect(second.event.eventType).toBe("asset.updated");
  });

  it("rolls back lease settlement if marking the event published fails",async()=>{
    const {service,store}=subject();await service.create(ctx(),registration);
    const claim=(await store.claim("tenant-a",60_000))!;
    await pool!.query("ALTER TABLE asset_event_outbox ADD CONSTRAINT test_publish_failure CHECK (published_at IS NULL)");
    await expect(store.acknowledge("tenant-a",claim.event.eventId,claim.leaseToken)).rejects.toThrow();
    const snapshot=await pool!.query("SELECT d.lease_token,o.published_at FROM asset_event_outbox o JOIN asset_event_outbox_delivery d ON d.outbox_id=o.id");
    expect(snapshot.rows[0]).toEqual({lease_token:claim.leaseToken,published_at:null});
    await pool!.query("ALTER TABLE asset_event_outbox DROP CONSTRAINT test_publish_failure");
    expect(await store.acknowledge("tenant-a",claim.event.eventId,claim.leaseToken)).toBe(true);
    expect(await store.claim("tenant-a",60_000)).toBeNull();
  });
});
