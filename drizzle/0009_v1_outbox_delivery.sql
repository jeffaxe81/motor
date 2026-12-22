-- Apply only through an explicitly authorized migration procedure.
-- Existing events remain unchanged. Delivery state is allocated when first claimed.
CREATE TABLE "asset_event_outbox_delivery" (
  "outbox_id" integer PRIMARY KEY NOT NULL,
  "lease_token" uuid,
  "lease_expires_at" timestamptz,
  "attempt_count" integer NOT NULL,
  "next_attempt_at" timestamptz,
  "last_failure_at" timestamptz,
  CONSTRAINT "asset_outbox_delivery_event_fk"
    FOREIGN KEY ("outbox_id") REFERENCES "asset_event_outbox"("id") ON DELETE RESTRICT,
  CONSTRAINT "asset_outbox_delivery_lease_pair_chk"
    CHECK (("lease_token" IS NULL) = ("lease_expires_at" IS NULL)),
  CONSTRAINT "asset_outbox_delivery_attempt_count_chk" CHECK ("attempt_count" >= 1)
);
