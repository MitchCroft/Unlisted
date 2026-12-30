CREATE TABLE `consent_taken_back` (
	`person_id` text NOT NULL,
	`number` integer NOT NULL,
	`taken_back_by` text NOT NULL,
	`taken_back_at` integer NOT NULL,
	PRIMARY KEY(`person_id`, `number`),
	FOREIGN KEY (`person_id`,`number`) REFERENCES `consent`(`person_id`,`number`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `person_permission` (
	`person_id` text NOT NULL,
	`account_id` text NOT NULL,
	`permission` text NOT NULL,
	PRIMARY KEY(`person_id`, `account_id`, `permission`),
	FOREIGN KEY (`person_id`,`account_id`) REFERENCES `person_access`(`person_id`,`account_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Written by hand, because drizzle-kit knows no triggers. As for a consent: what says that one was
-- taken back never changes, is never replaced, and goes only when the person does.
CREATE TRIGGER `consent_taken_back_not_changed` BEFORE UPDATE ON `consent_taken_back` BEGIN
	SELECT RAISE(ABORT, 'That a consent was taken back cannot be changed');
END;
--> statement-breakpoint
CREATE TRIGGER `consent_taken_back_not_replaced` BEFORE INSERT ON `consent_taken_back`
WHEN EXISTS (SELECT 1 FROM `consent_taken_back` WHERE `person_id` = NEW.`person_id` AND `number` = NEW.`number`) BEGIN
	SELECT RAISE(ABORT, 'That a consent was taken back cannot be replaced');
END;
--> statement-breakpoint
CREATE TRIGGER `consent_taken_back_not_deleted` BEFORE DELETE ON `consent_taken_back`
WHEN EXISTS (SELECT 1 FROM `person` WHERE `id` = OLD.`person_id`) BEGIN
	SELECT RAISE(ABORT, 'That a consent was taken back cannot be deleted while the person is there');
END;
