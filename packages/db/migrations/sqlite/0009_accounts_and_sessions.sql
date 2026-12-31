CREATE TABLE `local_login` (
	`account_id` text PRIMARY KEY NOT NULL,
	`login_name` text NOT NULL,
	`password_hash` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `local_login_name_idx` ON `local_login` (`login_name`);--> statement-breakpoint
CREATE TABLE `session` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`method` text NOT NULL,
	`started_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "session_method_check" CHECK("session"."method" in ('password', 'service'))
);
--> statement-breakpoint
CREATE INDEX `session_account_idx` ON `session` (`account_id`);