CREATE TABLE `mailbox_look` (
	`person_id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`got_to_end` integer DEFAULT false NOT NULL,
	`why_not` text,
	`new_replies` integer DEFAULT 0 NOT NULL,
	`unclear_mail` integer DEFAULT 0 NOT NULL,
	`had_more` integer DEFAULT false NOT NULL,
	`looked_myself_at` integer,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `pasted_reply` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	`pasted_by` text NOT NULL,
	`pasted_at` integer NOT NULL,
	`text` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `pasted_reply_person_idx` ON `pasted_reply` (`person_id`);--> statement-breakpoint
CREATE TABLE `waiting_form` (
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	`fingerprint` text NOT NULL,
	`form` text NOT NULL,
	PRIMARY KEY(`person_id`, `request_ref`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `person` ADD `reply_texts` text DEFAULT 'read-by-the-app' NOT NULL;--> statement-breakpoint
-- Added by hand, and so is the end of the old column: "on" stays on, and "off" stays off. Something else stays damaged.
UPDATE `person` SET `reply_texts` = CASE `keeps_replies` WHEN 1 THEN 'read-by-the-app' WHEN 0 THEN 'nothing' ELSE 'damaged' END;--> statement-breakpoint
ALTER TABLE `person` DROP COLUMN `keeps_replies`;--> statement-breakpoint
ALTER TABLE `reply` ADD `history_line` integer;--> statement-breakpoint
ALTER TABLE `reply` ADD `line_hash` text;--> statement-breakpoint
ALTER TABLE `reply` ADD `origin` text DEFAULT 'mailbox' NOT NULL;--> statement-breakpoint
ALTER TABLE `reply` ADD `for_owner_only` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `reply_line_idx` ON `reply` (`person_id`,`request_ref`,`history_line`,`line_hash`);--> statement-breakpoint
ALTER TABLE `seen_mail` ADD `tries` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `seen_mail` ADD `is_done` integer DEFAULT true NOT NULL;