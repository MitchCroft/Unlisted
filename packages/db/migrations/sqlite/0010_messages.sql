ALTER TABLE `event` ADD `job_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `event_once_per_job` ON `event` (`person_id`,`kind`,`job_id`);--> statement-breakpoint
ALTER TABLE `notification_channel` ADD `failed_at` integer;--> statement-breakpoint
ALTER TABLE `notification_channel` ADD `failure` text;