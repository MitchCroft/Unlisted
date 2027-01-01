CREATE TABLE `reminder_kept_back` (
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	`reason` text NOT NULL,
	`since` integer NOT NULL,
	`checksum` text NOT NULL,
	PRIMARY KEY(`person_id`, `request_ref`, `reason`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
