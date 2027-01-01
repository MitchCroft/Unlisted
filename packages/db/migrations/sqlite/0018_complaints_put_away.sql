CREATE TABLE `complaint_put_away` (
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	`about` text NOT NULL,
	PRIMARY KEY(`person_id`, `request_ref`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
