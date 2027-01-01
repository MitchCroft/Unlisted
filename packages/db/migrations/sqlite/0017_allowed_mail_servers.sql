CREATE TABLE `allowed_mail_server` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`host` text NOT NULL,
	`port` integer NOT NULL,
	`use` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `allowed_mail_server_idx` ON `allowed_mail_server` (`host`,`port`,`use`);