import { describe, expect, it } from "vitest";
import { createPostgresTestFixture, type PostgresTestFixture } from "./helpers/postgresFixture.js";

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

suite("PostgreSQL test fixture isolation", () => {
  it("isolates same-named tables and cleans up only the owned schema", async () => {
    if (!databaseUrl) throw new Error("DATABASE_URL required");
    let first: PostgresTestFixture | undefined;
    let second: PostgresTestFixture | undefined;
    try {
      first = await createPostgresTestFixture(databaseUrl);
      second = await createPostgresTestFixture(databaseUrl);
      expect(first.schema).not.toBe(second.schema);
      await Promise.all([
        first.pool.query("CREATE TABLE fixture_marker (marker text NOT NULL)"),
        second.pool.query("CREATE TABLE fixture_marker (marker text NOT NULL)"),
      ]);
      await first.pool.query("INSERT INTO fixture_marker VALUES ('first')");
      await second.pool.query("INSERT INTO fixture_marker VALUES ('second')");
      expect((await first.pool.query("SELECT marker FROM fixture_marker")).rows).toEqual([{ marker: "first" }]);
      expect((await second.pool.query("SELECT marker FROM fixture_marker")).rows).toEqual([{ marker: "second" }]);
      await first.dispose();
      expect((await second.pool.query("SELECT marker FROM fixture_marker")).rows).toEqual([{ marker: "second" }]);
      expect((await second.pool.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [first.schema])).rowCount).toBe(0);
    } finally {
      try { await first?.dispose(); }
      finally { await second?.dispose(); }
    }
  });
});
