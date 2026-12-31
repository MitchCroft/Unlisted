CREATE FUNCTION "audit_event_not_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
-- Written by hand, because drizzle-kit knows no triggers. An entry of the audit trail is never changed.
-- It can be removed with DELETE, which says which ones go, because whoever runs the app can limit how long
-- entries stay. TRUNCATE takes all of them without a look. A later migration that makes the table anew has
-- to make both triggers again, and the last step too. No step begins with a remark: when Postgres refuses
-- one, the app shows its first line.
BEGIN
	RAISE EXCEPTION 'An audit entry cannot be changed, and TRUNCATE is refused for this table';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_event_not_changed" BEFORE UPDATE ON "audit_event"
FOR EACH ROW EXECUTE FUNCTION "audit_event_not_changed"();
--> statement-breakpoint
CREATE TRIGGER "audit_event_not_emptied" BEFORE TRUNCATE ON "audit_event"
FOR EACH STATEMENT EXECUTE FUNCTION "audit_event_not_changed"();
--> statement-breakpoint
ALTER TABLE "audit_event"
	-- Also when a session has set its replication role.
	ENABLE ALWAYS TRIGGER "audit_event_not_changed",
	ENABLE ALWAYS TRIGGER "audit_event_not_emptied";
