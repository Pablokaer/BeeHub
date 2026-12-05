-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN "requestId" TEXT,
ADD COLUMN "userAgent" TEXT;

-- CreateIndex
CREATE INDEX "AuditLog_requestId_idx" ON "AuditLog"("requestId");

-- Append-only audit log (OPS-03, MOD-02). Applies to every role that writes rows, the app role
-- included; only the table owner can drop or disable the trigger.
--   * UPDATE may only redact: "actorId", "ip" and "userAgent" may become NULL (account deletion's
--     ON DELETE SET NULL, IP retention, erasure) and "metadata" may only lose keys. Every other
--     column, including any added later, is immutable.
--   * DELETE is allowed only for entries older than 180 days (retention purges).
--   * TRUNCATE is not row-level and is not covered; do not grant it to the app role.
CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."createdAt" < now() - interval '180 days' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'AuditLog is append-only: entry % is younger than 180 days and cannot be deleted', OLD.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF to_jsonb(NEW) - ARRAY['actorId', 'ip', 'userAgent', 'metadata'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['actorId', 'ip', 'userAgent', 'metadata']
    OR (NEW."actorId" IS DISTINCT FROM OLD."actorId" AND NEW."actorId" IS NOT NULL)
    OR (NEW.ip IS DISTINCT FROM OLD.ip AND NEW.ip IS NOT NULL)
    OR (NEW."userAgent" IS DISTINCT FROM OLD."userAgent" AND NEW."userAgent" IS NOT NULL)
    OR NOT (NEW.metadata <@ OLD.metadata)
  THEN
    RAISE EXCEPTION 'AuditLog is append-only: entry % can only be redacted, not changed', OLD.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "AuditLog_append_only"
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
