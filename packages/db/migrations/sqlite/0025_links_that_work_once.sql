CREATE TABLE `account_link` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`purpose` text NOT NULL,
	`account_id` text,
	`email` text,
	`sent_by_mail` integer NOT NULL,
	`made_by` text,
	`made_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`made_by`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_link_token_idx` ON `account_link` (`token_hash`);--> statement-breakpoint
CREATE INDEX `account_link_account_idx` ON `account_link` (`account_id`);--> statement-breakpoint
CREATE INDEX `account_link_ends_idx` ON `account_link` (`ends_at`);--> statement-breakpoint
ALTER TABLE `account` ADD `address_known_by` text DEFAULT 'nobody' NOT NULL;--> statement-breakpoint
-- Written by hand: who vouches for the address of each account that is there. With a password it is whoever
-- runs the app, unless the address came from a sign-in service. That is so when the service made the account,
-- and its owner chose a password later, which the audit trail says. Its old entries can be gone. The entry from
-- when the account was made is older than that one, so only while it is there, the other one is not just gone.
-- Without it nobody can tell, and the service has to vouch for the address.
UPDATE "account" SET "address_known_by" = CASE
	WHEN EXISTS (SELECT 1 FROM "local_login" WHERE "local_login"."account_id" = "account"."id")
		AND NOT EXISTS (SELECT 1 FROM "audit_event" WHERE "action" = 'first-password-chosen' AND instr("details", "account"."id") > 0)
		AND (
			EXISTS (SELECT 1 FROM "audit_event" WHERE "action" = 'account-added' AND instr("details", "account"."id") > 0)
			OR NOT (
				EXISTS (SELECT 1 FROM "identity" WHERE "identity"."account_id" = "account"."id")
				OR EXISTS (SELECT 1 FROM "disconnected_identity" WHERE "disconnected_identity"."account_id" = "account"."id")
			)
		)
		THEN 'operator'
	WHEN EXISTS (
		SELECT 1 FROM "identity"
		WHERE "identity"."account_id" = "account"."id"
			AND "identity"."email_at_login" = "account"."email"
			AND "identity"."email_verified" = 1
	) THEN 'service'
	ELSE 'nobody'
END;
