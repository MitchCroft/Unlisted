CREATE TABLE `disconnected_identity` (
	`issuer` text NOT NULL,
	`subject` text NOT NULL,
	`account_id` text NOT NULL,
	PRIMARY KEY(`issuer`, `subject`),
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `disconnected_identity_account_idx` ON `disconnected_identity` (`account_id`);--> statement-breakpoint
DROP INDEX `identity_account_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `identity_account_issuer_idx` ON `identity` (`account_id`,`issuer`);