CREATE TABLE `app_setting` (
	`id` text PRIMARY KEY NOT NULL,
	`how_often` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `person_schedule` (
	`person_id` text PRIMARY KEY NOT NULL,
	`minute` integer NOT NULL,
	`begun_on` text NOT NULL,
	`begun_that_day` integer NOT NULL,
	`wrote_new_on` text NOT NULL,
	`job_id` text,
	`behind_since` text,
	`version` integer NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `request_doubt` (
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	`since` integer NOT NULL,
	PRIMARY KEY(`person_id`, `request_ref`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `job` ADD `origin` text DEFAULT 'person' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `job_one_open_of_schedule` ON `job` (`origin`) WHERE "job"."origin" = 'schedule' and "job"."state" in ('queued', 'running');