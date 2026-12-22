import { randomUUID } from "node:crypto";
import { Pool } from "pg";

export interface PostgresTestFixture {
  pool: Pool;
  schema: string;
  dispose(): Promise<void>;
}

/** Every integration test owns a fresh namespace. Never drop shared tables. */
export async function createPostgresTestFixture(databaseUrl: string): Promise<PostgresTestFixture> {
  const schema = "inventory_test_" + randomUUID().replaceAll("-", "");
  const admin = new Pool({ connectionString: databaseUrl });
  let created = false;
  let pool: Pool | undefined;
  let disposed = false;
  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    try {
      if (pool) await pool.end();
    } finally {
      try {
        if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await admin.end();
      }
    }
  }
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    const result = await pool.query("SELECT current_schema() AS name");
    if (result.rows[0]?.name !== schema) throw new Error("Refusing migrations outside the temporary schema");
    return { pool, schema, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
