import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { assertOutboxDuration, assertOutboxTenant, type OutboxClaim, type OutboxStore } from "../application/outbox.js";

interface ClaimRow {
  event_id: string; event_type: string; event_version: string; tenant_id: string;
  asset_id: string; asset_version: number; correlation_id: string; occurred_at: Date;
  payload: Record<string, unknown>; lease_token: string; attempt_count: number;
}

export class PostgresOutboxStore implements OutboxStore {
  constructor(private readonly pool: Pool) {}

  async claim(tenantId: string, leaseMs: number): Promise<OutboxClaim | null> {
    assertOutboxTenant(tenantId);
    assertOutboxDuration(leaseMs);
    const token = randomUUID();
    // Lock one pending event, preserving version order for each asset.
    // The guarded upsert also prevents overwriting a live lease if a statement
    // snapshot preceded a competing claim's commit.
    const result = await this.pool.query<ClaimRow>(`
      WITH candidate AS MATERIALIZED (
        SELECT o.id
        FROM asset_event_outbox o
        LEFT JOIN asset_event_outbox_delivery d ON d.outbox_id = o.id
        WHERE o.tenant_id = $1 AND o.published_at IS NULL
          AND (d.lease_expires_at IS NULL OR d.lease_expires_at <= clock_timestamp())
          AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= clock_timestamp())
          AND NOT EXISTS (
            SELECT 1 FROM asset_event_outbox earlier
            WHERE earlier.tenant_id = o.tenant_id AND earlier.asset_id = o.asset_id
              AND earlier.asset_version < o.asset_version AND earlier.published_at IS NULL
          )
        ORDER BY o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED
      ), leased AS (
        INSERT INTO asset_event_outbox_delivery AS d
          (outbox_id, lease_token, lease_expires_at, attempt_count)
        SELECT id, $2::uuid, clock_timestamp() + ($3::integer * interval '1 millisecond'), 1
        FROM candidate
        ON CONFLICT (outbox_id) DO UPDATE SET
          lease_token = EXCLUDED.lease_token,
          lease_expires_at = clock_timestamp() + ($3::integer * interval '1 millisecond'),
          attempt_count = LEAST(d.attempt_count, 2147483646) + 1, next_attempt_at = NULL
        WHERE (d.lease_expires_at IS NULL OR d.lease_expires_at <= clock_timestamp())
          AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= clock_timestamp())
        RETURNING outbox_id, lease_token, attempt_count
      )
      SELECT o.event_id, o.event_type, o.event_version, o.tenant_id, o.asset_id, o.asset_version,
        o.correlation_id, o.occurred_at, o.payload, leased.lease_token, leased.attempt_count
      FROM leased JOIN asset_event_outbox o ON o.id = leased.outbox_id
    `, [tenantId, token, leaseMs]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      event: { eventId: row.event_id, eventType: row.event_type, eventVersion: row.event_version,
        tenantId: row.tenant_id, assetId: row.asset_id, assetVersion: row.asset_version,
        correlationId: row.correlation_id, occurredAt: row.occurred_at.toISOString(),
        payload: row.payload },
      leaseToken: row.lease_token, attemptCount: row.attempt_count,
    };
  }

  async acknowledge(tenantId: string, eventId: string, leaseToken: string): Promise<boolean> {
    assertOutboxTenant(tenantId);
    // All state transitions lock the parent first. Complete the event and clear
    // the lease atomically; an expired or superseded owner cannot confirm it.
    const result = await this.pool.query(`
      WITH target AS MATERIALIZED (
        SELECT id FROM asset_event_outbox
        WHERE tenant_id = $1 AND event_id = $2 AND published_at IS NULL FOR UPDATE
      ), settled AS (
        UPDATE asset_event_outbox_delivery d
        SET lease_token = NULL, lease_expires_at = NULL, next_attempt_at = NULL
        FROM target t WHERE d.outbox_id = t.id AND d.lease_token = $3::uuid
          AND d.lease_expires_at > clock_timestamp()
        RETURNING d.outbox_id
      )
      UPDATE asset_event_outbox o SET published_at = clock_timestamp()
      FROM settled s WHERE o.id = s.outbox_id RETURNING o.id
    `, [tenantId, eventId, leaseToken]);
    return result.rowCount === 1;
  }

  async reschedule(tenantId: string, eventId: string, leaseToken: string, delayMs: number): Promise<boolean> {
    assertOutboxTenant(tenantId);
    assertOutboxDuration(delayMs);
    const result = await this.pool.query(`
      WITH target AS MATERIALIZED (
        SELECT id FROM asset_event_outbox
        WHERE tenant_id = $1 AND event_id = $2 AND published_at IS NULL FOR UPDATE
      )
      UPDATE asset_event_outbox_delivery d SET
        lease_token = NULL, lease_expires_at = NULL,
        next_attempt_at = clock_timestamp() + ($4::integer * interval '1 millisecond'),
        last_failure_at = clock_timestamp()
      FROM target t WHERE d.outbox_id = t.id AND d.lease_token = $3::uuid
        AND d.lease_expires_at > clock_timestamp()
      RETURNING d.outbox_id
    `, [tenantId, eventId, leaseToken, delayMs]);
    return result.rowCount === 1;
  }
}
