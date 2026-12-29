ALTER TABLE `job` ADD `arguments` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `job` ADD `sequence` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `job` ADD `mark` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `job` ADD `beat` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `job_one_running_per_person` ON `job` (`person_id`) WHERE "job"."state" = 'running';