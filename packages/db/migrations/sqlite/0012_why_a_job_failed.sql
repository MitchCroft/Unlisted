ALTER TABLE `job` ADD `failure` text;--> statement-breakpoint
ALTER TABLE `job` ADD `told_at` integer;--> statement-breakpoint
CREATE INDEX `job_untold_idx` ON `job` (`finished_at`) WHERE "job"."failure" is not null and "job"."told_at" is null;