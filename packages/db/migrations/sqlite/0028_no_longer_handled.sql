CREATE TABLE `request_not_covered` (
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	PRIMARY KEY(`person_id`, `request_ref`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `request_view` ADD `no_longer_handled` text;