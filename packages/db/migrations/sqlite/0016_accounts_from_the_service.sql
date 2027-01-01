-- The sign-in service is set in the environment, so an identity belongs to no stored one any more.
-- Changed by hand: the app itself switches the foreign keys off and on.
CREATE TABLE `__new_identity` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`issuer` text NOT NULL,
	`subject` text NOT NULL,
	`email_at_login` text NOT NULL,
	`email_verified` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_identity`("id", "account_id", "issuer", "subject", "email_at_login", "email_verified") SELECT "id", "account_id", "issuer", "subject", "email_at_login", "email_verified" FROM `identity`;--> statement-breakpoint
DROP TABLE `identity`;--> statement-breakpoint
ALTER TABLE `__new_identity` RENAME TO `identity`;--> statement-breakpoint
CREATE UNIQUE INDEX `identity_issuer_subject_idx` ON `identity` (`issuer`,`subject`);--> statement-breakpoint
CREATE INDEX `identity_account_idx` ON `identity` (`account_id`);