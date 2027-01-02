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
ALTER TABLE `account` ADD `address_known_by` text DEFAULT 'nobody' NOT NULL;
