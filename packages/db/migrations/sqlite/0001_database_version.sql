CREATE TABLE `database_version` (
	`version` integer PRIMARY KEY NOT NULL,
	`app_version` text,
	`applied_at` integer
);
