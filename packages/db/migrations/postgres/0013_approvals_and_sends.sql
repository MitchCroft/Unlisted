CREATE TABLE "sending" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"number" integer NOT NULL,
	"job_id" text NOT NULL,
	"approved_by" text NOT NULL,
	"approved_at" timestamp (3) with time zone NOT NULL,
	"list_version" text NOT NULL,
	"profile_version" integer NOT NULL,
	"send_all_the_same" boolean NOT NULL,
	"consent" text NOT NULL,
	"mailbox" text NOT NULL,
	"fingerprint" text NOT NULL,
	"began_at" timestamp (3) with time zone,
	"kept_before" integer DEFAULT 0 NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"is_one_more" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp (3) with time zone,
	"stopped" text,
	"stopped_at_ref" text,
	"stopped_at_follow_up" text,
	"may_have_gone" text
);
--> statement-breakpoint
CREATE TABLE "sending_letter" (
	"send_id" text NOT NULL,
	"number" integer NOT NULL,
	"part" text NOT NULL,
	"request_ref" text NOT NULL,
	"follow_up" text,
	"kind" text NOT NULL,
	"broker_name" text NOT NULL,
	"fingerprint" text NOT NULL,
	"state" text NOT NULL,
	"said" text,
	"recipient" text,
	"subject" text,
	"text" text,
	CONSTRAINT "sending_letter_pk" PRIMARY KEY("send_id","number")
);
--> statement-breakpoint
ALTER TABLE "read_model" ADD COLUMN "letters_version" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "sending" ADD CONSTRAINT "sending_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sending_letter" ADD CONSTRAINT "sending_letter_send_id_sending_id_fk" FOREIGN KEY ("send_id") REFERENCES "sending"("id") ON DELETE cascade ON UPDATE no action;
-- Changed by hand: without "public". This upgrade made "sending" in the first schema of the search path of
-- that database, which can be another one, so it has to be found the way the app finds it (as in 0005).
--> statement-breakpoint
CREATE UNIQUE INDEX "sending_number_unique" ON "sending" USING btree ("person_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "sending_one_unfinished_per_person" ON "sending" USING btree ("person_id") WHERE "sending"."ended_at" is null;--> statement-breakpoint
UPDATE "read_model" SET "letters_version" = gen_random_uuid()::text;
