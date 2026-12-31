CREATE TABLE `untold_news` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`person_id` text NOT NULL,
	`job_id` text NOT NULL,
	`started_at` integer,
	`happened` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `untold_news_person_idx` ON `untold_news` (`person_id`);--> statement-breakpoint
ALTER TABLE `read_model` ADD `read_from` text;--> statement-breakpoint
ALTER TABLE `request_view` ADD `last_letter_id` text;