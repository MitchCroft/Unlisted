CREATE TABLE `letter` (
	`person_id` text NOT NULL,
	`status` text NOT NULL,
	`number` integer NOT NULL,
	`request_ref` text NOT NULL,
	`follow_up` text,
	`kind` text NOT NULL,
	`broker_name` text NOT NULL,
	`recipient` text,
	`subject` text,
	`sent_at` integer,
	`by_hand_only` integer DEFAULT false NOT NULL,
	`text` text NOT NULL,
	PRIMARY KEY(`person_id`, `status`, `number`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "letter_status_check" CHECK("letter"."status" in ('waiting', 'sent'))
);
--> statement-breakpoint
CREATE INDEX `letter_request_idx` ON `letter` (`person_id`,`request_ref`);--> statement-breakpoint
CREATE TABLE `read_model` (
	`person_id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`read_at` integer,
	`fingerprint` text,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `request_view` ADD `broker_key` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `request_view` ADD `own_phone_company` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `request_view` ADD `via` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `request_view` ADD `law` text;--> statement-breakpoint
ALTER TABLE `request_view` ADD `reminder_after_days` integer;--> statement-breakpoint
ALTER TABLE `request_view` ADD `answer` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `request_view` ADD `reminder` text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `request_view` ADD `reminded_at` integer;--> statement-breakpoint
ALTER TABLE `request_view` ADD `notice_due_at` integer;--> statement-breakpoint
ALTER TABLE `request_view` ADD `send_refused` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `request_view` ADD `by_hand_only` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `request_view` ADD `last_event` text;--> statement-breakpoint
ALTER TABLE `request_view` ADD `their_ref` text;--> statement-breakpoint
ALTER TABLE `request_view` ADD `bounced_to` text;--> statement-breakpoint
ALTER TABLE `request_view` ADD `form_text` text;--> statement-breakpoint
ALTER TABLE `request_view` ADD `log` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `request_view` ADD `checksum` text DEFAULT '' NOT NULL;