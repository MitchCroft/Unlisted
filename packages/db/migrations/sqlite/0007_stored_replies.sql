CREATE TABLE `seen_mail` (
	`person_id` text NOT NULL,
	`mail` text NOT NULL,
	PRIMARY KEY(`person_id`, `mail`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Changed by hand from here to the index: no app has written a reply yet, but if there is one, the
-- time for which its text is kept begins when it came. The app itself switches the foreign keys off.
CREATE TABLE `__new_reply` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	`number` integer DEFAULT 0 NOT NULL,
	`received_at` integer NOT NULL,
	`stored_at` integer NOT NULL,
	`class` text NOT NULL,
	`read_at` integer,
	`old_noted_at` integer,
	`no_content_because` text,
	`is_cut` integer DEFAULT false NOT NULL,
	`has_attachments` integer DEFAULT false NOT NULL,
	`sender` text,
	`subject` text,
	`text` text,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_reply` (`id`, `person_id`, `request_ref`, `received_at`, `stored_at`, `class`, `sender`, `subject`, `text`)
SELECT `id`, `person_id`, `request_ref`, `received_at`, `received_at`, `class`, `sender`, `subject`, `text` FROM `reply`;--> statement-breakpoint
DROP TABLE `reply`;--> statement-breakpoint
ALTER TABLE `__new_reply` RENAME TO `reply`;--> statement-breakpoint
CREATE INDEX `reply_request_idx` ON `reply` (`person_id`,`request_ref`);--> statement-breakpoint
CREATE INDEX `reply_stored_idx` ON `reply` (`stored_at`);--> statement-breakpoint
ALTER TABLE `person` ADD `keeps_replies` integer DEFAULT true NOT NULL;