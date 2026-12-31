CREATE TABLE `sending` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`number` integer NOT NULL,
	`job_id` text NOT NULL,
	`approved_by` text NOT NULL,
	`approved_at` integer NOT NULL,
	`list_version` text NOT NULL,
	`profile_version` integer NOT NULL,
	`send_all_the_same` integer NOT NULL,
	`consent` text NOT NULL,
	`mailbox` text NOT NULL,
	`fingerprint` text NOT NULL,
	`began_at` integer,
	`kept_before` integer DEFAULT 0 NOT NULL,
	`tries` integer DEFAULT 0 NOT NULL,
	`is_one_more` integer DEFAULT false NOT NULL,
	`ended_at` integer,
	`stopped` text,
	`stopped_at_ref` text,
	`stopped_at_follow_up` text,
	`may_have_gone` text,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sending_number_unique` ON `sending` (`person_id`,`number`);--> statement-breakpoint
CREATE UNIQUE INDEX `sending_one_unfinished_per_person` ON `sending` (`person_id`) WHERE "sending"."ended_at" is null;--> statement-breakpoint
CREATE TABLE `sending_letter` (
	`send_id` text NOT NULL,
	`number` integer NOT NULL,
	`part` text NOT NULL,
	`request_ref` text NOT NULL,
	`follow_up` text,
	`kind` text NOT NULL,
	`broker_name` text NOT NULL,
	`fingerprint` text NOT NULL,
	`state` text NOT NULL,
	`said` text,
	`recipient` text,
	`subject` text,
	`text` text,
	PRIMARY KEY(`send_id`, `number`),
	FOREIGN KEY (`send_id`) REFERENCES `sending`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `read_model` ADD `letters_version` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `read_model` SET `letters_version` = lower(hex(randomblob(16)));
