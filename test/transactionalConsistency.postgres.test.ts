import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssetService } from "../src/application/assetService.js";
import { PostgresAssetRepository } from "../src/persistence/postgresAssetRepository.js";

const url=process.env.DATABASE_URL;
const migrations=["0000_m1_assets.sql","0001_m2_asset_history.sql","0002_m3_asset_locations.sql","0003_m6_asset_evidence.sql","0004_m7_asset_inspections.sql","0005_m8_asset_maintenance.sql","0006_m9_asset_relations.sql","0007_m10_asset_dispatch_references.sql","0008_m11_asset_telemetry.sql"];
let admin:Pool|undefined, pool:Pool|undefined, schema:string|undefined;
const context=(tenantId="tenant-a")=>({tenantId,userId:"writer",correlationId:"corr-pg-transaction-01",permissions:["assets:read","assets:write"]});
const registration={code:"TX-1",name:"Sensor",assetType:"sensor",status:"active",technicalData:{}};
const suite=url?describe:describe.skip;

suite("PostgreSQL isolated mutation and aggregate regressions",()=>{
  beforeEach(async()=>{
    if(!url)throw new Error("Test database required");
    schema="inventory_test_"+randomUUID().replaceAll("-","");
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
  it("normalizes real concurrent uniqueness conflicts, without orphan audit/version/outbox rows",async()=>{
    const repo=new PostgresAssetRepository(pool!);
    // Force the optimistic lookup to miss so the database remains the authority.
    vi.spyOn(repo,"findByCode").mockResolvedValue(null);
    const service=new AssetService(repo);
    const results=await Promise.allSettled(Array.from({length:12},()=>service.create(context(),registration)));
    expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    for(const r of results)if(r.status==="rejected")expect(r.reason).toMatchObject({code:"asset.code_conflict",httpStatus:409});
    for(const table of ["assets","asset_audit_log","asset_versions","asset_event_outbox"]){
      const rows=await pool!.query(`SELECT count(*)::int AS count FROM ${table}`);
      expect(rows.rows[0].count).toBe(1);
    }
  });
  it("rolls back state, audit and history on outbox failure, then retries cleanly",async()=>{
    const service=new AssetService(new PostgresAssetRepository(pool!));
    const asset=await service.create(context(),registration);
    await pool!.query("ALTER TABLE asset_event_outbox ADD CONSTRAINT test_outbox_failure CHECK (event_type <> 'asset.updated')");
    await expect(service.update(context(),asset.id,{expectedVersion:1,status:"maintenance"})).rejects.toThrow();
    expect(await service.get(context(),asset.id)).toMatchObject({version:1,status:"active"});
    for(const table of ["asset_audit_log","asset_versions","asset_event_outbox"]){
      const rows=await pool!.query(`SELECT count(*)::int AS count FROM ${table}`);
      expect(rows.rows[0].count).toBe(1);
    }
    await pool!.query("ALTER TABLE asset_event_outbox DROP CONSTRAINT test_outbox_failure");
    expect(await service.update(context(),asset.id,{expectedVersion:1,status:"maintenance"})).toMatchObject({version:2,status:"maintenance"});
    for(const table of ["asset_audit_log","asset_versions","asset_event_outbox"]){
      const rows=await pool!.query(`SELECT count(*)::int AS count FROM ${table}`);
      expect(rows.rows[0].count).toBe(2);
    }
  });
  it("aggregates status, maintenance and finalized inspections within one tenant",async()=>{
    const service=new AssetService(new PostgresAssetRepository(pool!));
    const a=await service.create(context(),{...registration,status:"__proto__"});
    await service.create(context(),{...registration,code:"TX-2",status:"constructor"});
    const b=await service.create(context("tenant-b"),{...registration,status:"constructor"});
    const maintenance={kind:"preventive",description:"Check",parts:[],costs:[{category:"labor",amount:12.34,currency:"BRL"}],source:"host"};
    await service.recordMaintenance(context(),a.id,maintenance);
    await service.recordMaintenance(context("tenant-b"),b.id,{...maintenance,costs:[{category:"labor",amount:99,currency:"BRL"}]});
    await service.recordInspection(context(),a.id,{checklistReference:"check",responses:{},result:"ok",source:"host"});
    const result=await service.inventoryIndicators(context());
    expect(result).toMatchObject({totalAssets:2,maintenanceRecords:1,maintenanceTotalCost:12.34,finalizedInspections:1});
    expect(Object.hasOwn(result.assetsByStatus,"__proto__")).toBe(true);
    expect(result.assetsByStatus["__proto__"]).toBe(1);
    expect(result.assetsByStatus["constructor"]).toBe(1);
    expect(await service.inventoryIndicators(context("empty"))).toEqual({totalAssets:0,assetsByStatus:{},maintenanceRecords:0,maintenanceTotalCost:0,finalizedInspections:0});
  });
});
