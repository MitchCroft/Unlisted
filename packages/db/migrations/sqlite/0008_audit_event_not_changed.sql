-- Written by hand, because drizzle-kit knows no triggers. An entry of the audit trail is never changed
-- and never replaced. It can be removed, because whoever runs the app can limit how long entries stay. A
-- later migration that makes the table anew has to make both triggers again.
CREATE TRIGGER `audit_event_not_changed` BEFORE UPDATE ON `audit_event` BEGIN
	SELECT RAISE(ABORT, 'An audit entry cannot be changed');
END;
--> statement-breakpoint
CREATE TRIGGER `audit_event_not_replaced` BEFORE INSERT ON `audit_event`
WHEN EXISTS (SELECT 1 FROM `audit_event` WHERE `id` = NEW.`id`) BEGIN
	SELECT RAISE(ABORT, 'An audit entry cannot be replaced');
END;
