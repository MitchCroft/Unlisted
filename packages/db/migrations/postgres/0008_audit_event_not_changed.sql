-- Written by hand, because drizzle-kit knows no triggers. An entry of the audit trail is never changed.
-- It can be removed, because whoever runs the app can limit how long entries stay. A later migration that
-- makes the table anew has to make both triggers again.
CREATE FUNCTION "audit_event_not_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'An audit entry cannot be changed, and not all of them can be removed at once';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_event_not_changed" BEFORE UPDATE ON "audit_event"
FOR EACH ROW EXECUTE FUNCTION "audit_event_not_changed"();
--> statement-breakpoint
-- The app removes old entries with DELETE, which says which ones. TRUNCATE takes all without a look.
CREATE TRIGGER "audit_event_not_emptied" BEFORE TRUNCATE ON "audit_event"
FOR EACH STATEMENT EXECUTE FUNCTION "audit_event_not_changed"();
