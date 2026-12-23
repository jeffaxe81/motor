import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { OutboxWorker, PostgresOutboxStore } from "../dist/index.js";

// This target is intentionally separate from DATABASE_URL, and restricted to
// the dedicated local test database. Never operate on a deployment database.
function testDatabaseUrl() {
  const value = process.env.INVENTORY_SMOKE_DATABASE_URL;
  if (!value) throw new Error("INVENTORY_SMOKE_DATABASE_URL must explicitly name the disposable local test database");
  let url;
  try { url = new URL(value); } catch { throw new Error("Invalid standalone smoke database URL"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      url.hostname !== "127.0.0.1" || url.pathname !== "/asset_inventory_test" ||
      url.search || url.hash) throw new Error("Standalone smoke requires 127.0.0.1/asset_inventory_test without connection options");
  return url;
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function closeServer(server) {
  if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

async function freePort() {
  const server = createServer();
  try { return await listen(server); }
  finally { await closeServer(server); }
}

async function launch(databaseUrl, credentials) {
  const port = await freePort();
  const child = spawn(process.execPath, ["dist/main.js"], {
    env: { ...process.env, DATABASE_URL: databaseUrl, INVENTORY_HOST: "127.0.0.1", INVENTORY_PORT: String(port),
      INVENTORY_CLIENTS_JSON: JSON.stringify(credentials) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let listening = false;
  let spawnFailed = false;
  let startupOutput = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    startupOutput = (startupOutput + chunk).slice(-512);
    if (startupOutput.includes("Inventory service listening")) listening = true;
  });
  child.stderr.resume(); // Do not print connection strings or child error data.
  child.on("error", () => { spawnFailed = true; });
  const exited = new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));
  async function stop() {
    if (spawnFailed) return;
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const result = await Promise.race([exited, delay(12_000, null, { ref: false })]);
    if (!result) {
      child.kill("SIGKILL");
      await exited;
      throw new Error("Service failed to stop within its shutdown deadline");
    }
    assert.deepEqual(result, { code: 0, signal: null }, "service must exit cleanly");
  }
  const base = "http://127.0.0.1:" + port;
  try {
    const deadline = Date.now() + 8_000;
    while (!listening && !spawnFailed && child.exitCode === null && Date.now() < deadline) await delay(25);
    assert.ok(listening && !spawnFailed && child.exitCode === null, "compiled service did not start");
    return { stop, async request(path, { token, method = "GET", body, headers = {} } = {}) {
      const response = await fetch(base + path, { method,
        headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(5_000) });
      return { status: response.status, body: await response.json(), headers: response.headers };
    } };
  } catch (error) {
    try { await stop(); } catch { /* preserve the startup failure */ }
    throw error;
  }
}

const token = () => randomBytes(32).toString("base64url");
const credential = (secret, tenantId, userId, permissions) => ({
  tokenSha256: createHash("sha256").update(secret).digest("hex"), tenantId, userId, permissions,
});
const registration = { code: "SMOKE-001", name: "Synthetic smoke asset", assetType: "sensor", status: "active", technicalData: {} };

test("compiled standalone HTTP and durable Outbox on disposable PostgreSQL", { timeout: 60_000 }, async t => {
  const databaseUrl = testDatabaseUrl();
  const schema = "inventory_smoke_" + randomUUID().replaceAll("-", "");
  const admin = new Pool({ connectionString: databaseUrl.href, connectionTimeoutMillis: 3_000 });
  let created = false;
  let pool;
  let service;
  const a = token(), b = token(), readOnly = token(), rotated = token();
  const rw = ["assets:read", "assets:write"];
  const clients = [credential(a, "tenant-a", "host-a", rw), credential(b, "tenant-b", "host-b", rw), credential(readOnly, "tenant-a", "reader-a", ["assets:read"])];
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    const scoped = new URL(databaseUrl);
    scoped.searchParams.set("options", "-c search_path=" + schema);
    pool = new Pool({ connectionString: scoped.href, connectionTimeoutMillis: 3_000 });
    assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema);

    service = await launch(scoped.href, clients);
    assert.equal((await service.request("/health/live")).status, 200);
    const notReady = await service.request("/health/ready");
    assert.equal(notReady.status, 503);
    assert.deepEqual(notReady.body, { status: "unavailable" });
    assert.equal(notReady.headers.get("cache-control"), "no-store");
    for (const migration of (await readdir("drizzle")).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()) {
      await pool.query(await readFile("drizzle/" + migration, "utf8"));
    }
    assert.equal((await service.request("/health/ready")).status, 200);
    t.diagnostic("PASS: compiled service, incomplete schema 503, migrations in disposable namespace, readiness 200");

    const anonymous = await service.request("/api/v1/assets", { headers: { "x-tenant-id": "tenant-a" } });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.headers.get("www-authenticate"), "Bearer");
    assert.equal((await service.request("/api/v1/assets", { token: token() })).status, 401);
    const assetA = await service.request("/api/v1/assets", { token: a, method: "POST", body: registration, headers: { "x-correlation-id": "corr-smoke-create" } });
    assert.equal(assetA.status, 201);
    const id = assetA.body.id;
    assert.equal(assetA.body.tenantId, "tenant-a");
    const assetB = await service.request("/api/v1/assets", { token: b, method: "POST", body: registration });
    assert.equal(assetB.status, 201); // identical code is independent per tenant
    assert.equal(assetB.body.tenantId, "tenant-b");
    const assetPath = "/api/v1/assets/" + id;
    assert.equal((await service.request(assetPath, { token: b, headers: { "x-tenant-id": "tenant-a", "x-permissions": "assets:write" } })).status, 404);
    assert.equal((await service.request(assetPath, { token: readOnly, method: "PATCH", body: { expectedVersion: 1, status: "maintenance" } })).status, 403);
    assert.equal((await service.request(assetPath, { token: readOnly })).status, 200);
    const link = { referenceType: "occurrence", referenceId: "OCC-SMOKE", source: "dispatch", idempotencyKey: "tenant-a:occurrence:OCC-SMOKE" };
    const linksPath = assetPath + "/dispatch-references";
    assert.equal((await service.request(linksPath, { token: a, method: "POST", body: link, headers: { "x-inventory-expected-tenant": "tenant-b" } })).status, 403);
    assert.deepEqual((await service.request(linksPath, { token: a })).body, []);
    // The assertion also protects write commands before the repository is invoked.
    assert.equal((await service.request(assetPath, { token: a, headers: { "x-inventory-expected-tenant": "tenant-a" } })).status, 200);
    const changed = await service.request(assetPath, { token: a, method: "PATCH", body: { expectedVersion: 1, status: "maintenance" } });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.version, 2);
    assert.equal((await service.request(assetPath, { token: a, method: "PATCH", body: { expectedVersion: 1, status: "inactive" } })).status, 409);
    t.diagnostic("PASS: machine credentials, two tenants, spoofed headers, read-only grants and optimistic concurrency over HTTP");

    await service.stop();
    service = undefined;
    service = await launch(scoped.href, [credential(rotated, "tenant-a", "host-a", rw), clients[1], clients[2]]);
    assert.equal((await service.request("/health/ready")).status, 200);
    assert.equal((await service.request(assetPath, { token: a })).status, 401);
    const persisted = await service.request(assetPath, { token: rotated });
    assert.equal(persisted.status, 200);
    assert.equal(persisted.body.version, 2);
    assert.equal(persisted.body.status, "maintenance");
    t.diagnostic("PASS: SIGTERM, restart, persistence and credential rotation");

    // Test-only durable receiver. No external publisher is configured or called.
    await pool.query("CREATE TABLE smoke_consumer_receipts (event_id text PRIMARY KEY, tenant_id text NOT NULL, asset_version integer NOT NULL)");
    let loseReceipt = true;
    const received = [];
    const publisher = { async publish(event, signal) {
      signal.throwIfAborted();
      received.push(event.eventId);
      await pool.query("INSERT INTO smoke_consumer_receipts VALUES ($1,$2,$3) ON CONFLICT (event_id) DO NOTHING", [event.eventId, event.tenantId, event.assetVersion]);
      if (loseReceipt) { loseReceipt = false; throw new Error("synthetic confirmation loss"); }
    } };
    const worker = () => new OutboxWorker(new PostgresOutboxStore(pool), publisher, { tenantId: "tenant-a", baseRetryMs: 1000 });
    assert.equal(await worker().runOnce(), "retry_scheduled");
    await pool.query("UPDATE asset_event_outbox_delivery SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE next_attempt_at IS NOT NULL");
    assert.equal(await worker().runOnce(), "published");
    assert.equal(received[0], received[1]);
    assert.equal(await worker().runOnce(), "published");
    assert.equal(await worker().runOnce(), "idle");
    assert.deepEqual((await pool.query("SELECT tenant_id, asset_version FROM smoke_consumer_receipts ORDER BY asset_version")).rows,
      [{ tenant_id: "tenant-a", asset_version: 1 }, { tenant_id: "tenant-a", asset_version: 2 }]);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM asset_event_outbox WHERE tenant_id='tenant-b' AND published_at IS NULL")).rows[0].count, 1);
    t.diagnostic("PASS: compiled worker, durable synthetic receiver, retry after confirmation loss with stable eventId, deduplication and tenant isolation");

    await service.stop();
    service = undefined;
    // A local port that actively rejects connections simulates an unavailable database.
    const unavailable = createServer(socket => socket.destroy());
    try {
      const unavailablePort = await listen(unavailable);
      const bad = new URL(scoped);
      bad.port = String(unavailablePort);
      service = await launch(bad.href, clients);
      assert.equal((await service.request("/health/live")).status, 200);
      const unavailableResponse = await service.request("/health/ready");
      assert.equal(unavailableResponse.status, 503);
      assert.deepEqual(unavailableResponse.body, { status: "unavailable" });
      await service.stop();
      service = undefined;
    } finally { await closeServer(unavailable); }
    t.diagnostic("PASS: unreachable PostgreSQL keeps liveness and reports readiness 503 without internal details");
  } finally {
    try { if (service) await service.stop(); }
    finally {
      try { if (pool) await pool.end(); }
      finally {
        try { if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`); }
        finally { await admin.end(); }
      }
    }
  }
});
