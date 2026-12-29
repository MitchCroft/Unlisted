CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "account_role_check" CHECK ("account"."role" in ('admin', 'user'))
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text,
	"account_id" text,
	"action" text NOT NULL,
	"details" jsonb NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_provider" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb NOT NULL,
	"encrypted_secret" text,
	"enabled" boolean NOT NULL,
	"auto_provision" boolean DEFAULT false NOT NULL,
	"allowed_email_domains" jsonb NOT NULL,
	"group_rules" jsonb NOT NULL,
	"default_role" text DEFAULT 'user' NOT NULL,
	CONSTRAINT "auth_provider_kind_check" CHECK ("auth_provider"."kind" in ('local', 'oidc')),
	CONSTRAINT "auth_provider_default_role_check" CHECK ("auth_provider"."default_role" in ('admin', 'user'))
);
--> statement-breakpoint
CREATE TABLE "event" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"email_at_login" text NOT NULL,
	"email_verified" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"requested_by" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	"started_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone,
	"exit_code" integer,
	"log_ref" text,
	"attempt" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"kind" text NOT NULL,
	"preset" text,
	"settings" jsonb NOT NULL,
	"encrypted_secret" text,
	"last_test_at" timestamp (3) with time zone,
	"last_test_result" text
);
--> statement-breakpoint
CREATE TABLE "notification" (
	"account_id" text NOT NULL,
	"event_id" text NOT NULL,
	"read_at" timestamp (3) with time zone,
	CONSTRAINT "notification_pk" PRIMARY KEY("account_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "notification_channel" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"kind" text NOT NULL,
	"settings" jsonb NOT NULL,
	"encrypted_secret" text,
	"enabled" boolean NOT NULL,
	"event_filters" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_account_id" text NOT NULL,
	"display_name" text NOT NULL,
	"jurisdiction" text,
	"review_mode" text NOT NULL,
	"autopilot" boolean DEFAULT false NOT NULL,
	"status" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person_access" (
	"person_id" text NOT NULL,
	"account_id" text NOT NULL,
	"rights" text NOT NULL,
	CONSTRAINT "person_access_pk" PRIMARY KEY("person_id","account_id"),
	CONSTRAINT "person_access_rights_check" CHECK ("person_access"."rights" in ('view', 'manage'))
);
--> statement-breakpoint
CREATE TABLE "reply" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"request_ref" text NOT NULL,
	"received_at" timestamp (3) with time zone NOT NULL,
	"class" text NOT NULL,
	"sender" text NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "request_view" (
	"person_id" text NOT NULL,
	"request_ref" text NOT NULL,
	"broker_name" text NOT NULL,
	"state" text NOT NULL,
	"sent_at" timestamp (3) with time zone,
	"due_at" timestamp (3) with time zone,
	"next_action" text,
	CONSTRAINT "request_view_pk" PRIMARY KEY("person_id","request_ref")
);
--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity" ADD CONSTRAINT "identity_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity" ADD CONSTRAINT "identity_provider_id_auth_provider_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."auth_provider"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job" ADD CONSTRAINT "job_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job" ADD CONSTRAINT "job_requested_by_account_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."account"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_connection" ADD CONSTRAINT "mail_connection_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channel" ADD CONSTRAINT "notification_channel_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_owner_account_id_account_id_fk" FOREIGN KEY ("owner_account_id") REFERENCES "public"."account"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_access" ADD CONSTRAINT "person_access_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_access" ADD CONSTRAINT "person_access_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply" ADD CONSTRAINT "reply_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_view" ADD CONSTRAINT "request_view_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_email_idx" ON "account" USING btree ("email");--> statement-breakpoint
CREATE INDEX "audit_event_person_idx" ON "audit_event" USING btree ("person_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_event_occurred_idx" ON "audit_event" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "event_person_idx" ON "event" USING btree ("person_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_issuer_subject_idx" ON "identity" USING btree ("issuer","subject");--> statement-breakpoint
CREATE INDEX "identity_account_idx" ON "identity" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "job_person_idx" ON "job" USING btree ("person_id","created_at");--> statement-breakpoint
CREATE INDEX "job_state_idx" ON "job" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "mail_connection_person_idx" ON "mail_connection" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "notification_event_idx" ON "notification" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "notification_channel_account_idx" ON "notification_channel" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "person_owner_idx" ON "person" USING btree ("owner_account_id");--> statement-breakpoint
CREATE INDEX "person_access_account_idx" ON "person_access" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "reply_request_idx" ON "reply" USING btree ("person_id","request_ref");--> statement-breakpoint
CREATE INDEX "reply_received_idx" ON "reply" USING btree ("received_at");