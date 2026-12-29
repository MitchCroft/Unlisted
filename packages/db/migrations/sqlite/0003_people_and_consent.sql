CREATE TABLE `consent` (
	`person_id` text NOT NULL,
	`number` integer NOT NULL,
	`profile_version` integer NOT NULL,
	`given_by` text NOT NULL,
	`given_at` integer NOT NULL,
	`given_for` text NOT NULL,
	`wording` text NOT NULL,
	PRIMARY KEY(`person_id`, `number`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "consent_given_for_check" CHECK("consent"."given_for" in ('self', 'guardian'))
);
--> statement-breakpoint
ALTER TABLE `person` ADD `full_name` text;--> statement-breakpoint
ALTER TABLE `person` ADD `email` text;--> statement-breakpoint
ALTER TABLE `person` ADD `other_emails` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `person` ADD `reply_only` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `person` ADD `city` text;--> statement-breakpoint
ALTER TABLE `person` ADD `region` text;--> statement-breakpoint
ALTER TABLE `person` ADD `country` text;--> statement-breakpoint
ALTER TABLE `person` ADD `profile_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `person` ADD `starting_set` text DEFAULT 'people-search' NOT NULL;--> statement-breakpoint
ALTER TABLE `person` ADD `folder_made_at` integer;--> statement-breakpoint
-- Written by hand, because drizzle-kit knows no triggers. A consent never changes, is
-- never replaced, and goes only when the person does: by then the person is not there any more.
CREATE TRIGGER `consent_not_changed` BEFORE UPDATE ON `consent` BEGIN
	SELECT RAISE(ABORT, 'A consent cannot be changed');
END;
--> statement-breakpoint
CREATE TRIGGER `consent_not_replaced` BEFORE INSERT ON `consent`
WHEN EXISTS (SELECT 1 FROM `consent` WHERE `person_id` = NEW.`person_id` AND `number` = NEW.`number`) BEGIN
	SELECT RAISE(ABORT, 'A consent cannot be replaced');
END;
--> statement-breakpoint
CREATE TRIGGER `consent_not_deleted` BEFORE DELETE ON `consent`
WHEN EXISTS (SELECT 1 FROM `person` WHERE `id` = OLD.`person_id`) BEGIN
	SELECT RAISE(ABORT, 'A consent cannot be deleted while the person is there');
END;
