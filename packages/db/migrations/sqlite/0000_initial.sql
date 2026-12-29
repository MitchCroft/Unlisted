CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "account_role_check" CHECK("account"."role" in ('admin', 'user'))
);
--> statement-breakpoint
CREATE INDEX `account_email_idx` ON `account` (`email`);--> statement-breakpoint
CREATE TABLE `audit_event` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text,
	`account_id` text,
	`action` text NOT NULL,
	`details` text NOT NULL,
	`occurred_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_event_person_idx` ON `audit_event` (`person_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `audit_event_occurred_idx` ON `audit_event` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `auth_provider` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`config` text NOT NULL,
	`encrypted_secret` text,
	`enabled` integer NOT NULL,
	`auto_provision` integer DEFAULT false NOT NULL,
	`allowed_email_domains` text NOT NULL,
	`group_rules` text NOT NULL,
	`default_role` text DEFAULT 'user' NOT NULL,
	CONSTRAINT "auth_provider_kind_check" CHECK("auth_provider"."kind" in ('local', 'oidc')),
	CONSTRAINT "auth_provider_default_role_check" CHECK("auth_provider"."default_role" in ('admin', 'user'))
);
--> statement-breakpoint
CREATE TABLE `event` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`kind` text NOT NULL,
	`severity` text NOT NULL,
	`payload` text NOT NULL,
	`occurred_at` integer NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `event_person_idx` ON `event` (`person_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `identity` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`issuer` text NOT NULL,
	`subject` text NOT NULL,
	`email_at_login` text NOT NULL,
	`email_verified` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`provider_id`) REFERENCES `auth_provider`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `identity_issuer_subject_idx` ON `identity` (`issuer`,`subject`);--> statement-breakpoint
CREATE INDEX `identity_account_idx` ON `identity` (`account_id`);--> statement-breakpoint
CREATE TABLE `job` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`requested_by` text,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`exit_code` integer,
	`log_ref` text,
	`attempt` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `job_person_idx` ON `job` (`person_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `job_state_idx` ON `job` (`state`,`created_at`);--> statement-breakpoint
CREATE TABLE `mail_connection` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`kind` text NOT NULL,
	`preset` text,
	`settings` text NOT NULL,
	`encrypted_secret` text,
	`last_test_at` integer,
	`last_test_result` text,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mail_connection_person_idx` ON `mail_connection` (`person_id`);--> statement-breakpoint
CREATE TABLE `notification` (
	`account_id` text NOT NULL,
	`event_id` text NOT NULL,
	`read_at` integer,
	PRIMARY KEY(`account_id`, `event_id`),
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`event_id`) REFERENCES `event`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notification_event_idx` ON `notification` (`event_id`);--> statement-breakpoint
CREATE TABLE `notification_channel` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`settings` text NOT NULL,
	`encrypted_secret` text,
	`enabled` integer NOT NULL,
	`event_filters` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notification_channel_account_idx` ON `notification_channel` (`account_id`);--> statement-breakpoint
CREATE TABLE `person` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_account_id` text NOT NULL,
	`display_name` text NOT NULL,
	`jurisdiction` text,
	`review_mode` text NOT NULL,
	`autopilot` integer DEFAULT false NOT NULL,
	`status` text NOT NULL,
	FOREIGN KEY (`owner_account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `person_owner_idx` ON `person` (`owner_account_id`);--> statement-breakpoint
CREATE TABLE `person_access` (
	`person_id` text NOT NULL,
	`account_id` text NOT NULL,
	`rights` text NOT NULL,
	PRIMARY KEY(`person_id`, `account_id`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "person_access_rights_check" CHECK("person_access"."rights" in ('view', 'manage'))
);
--> statement-breakpoint
CREATE INDEX `person_access_account_idx` ON `person_access` (`account_id`);--> statement-breakpoint
CREATE TABLE `reply` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	`received_at` integer NOT NULL,
	`class` text NOT NULL,
	`sender` text NOT NULL,
	`subject` text NOT NULL,
	`text` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `reply_request_idx` ON `reply` (`person_id`,`request_ref`);--> statement-breakpoint
CREATE INDEX `reply_received_idx` ON `reply` (`received_at`);--> statement-breakpoint
CREATE TABLE `request_view` (
	`person_id` text NOT NULL,
	`request_ref` text NOT NULL,
	`broker_name` text NOT NULL,
	`state` text NOT NULL,
	`sent_at` integer,
	`due_at` integer,
	`next_action` text,
	PRIMARY KEY(`person_id`, `request_ref`),
	FOREIGN KEY (`person_id`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE cascade
);
