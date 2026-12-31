CREATE TABLE "mailbox_look" (
	"person_id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"got_to_end" boolean DEFAULT false NOT NULL,
	"why_not" text,
	"new_replies" integer DEFAULT 0 NOT NULL,
	"unclear_mail" integer DEFAULT 0 NOT NULL,
	"had_more" boolean DEFAULT false NOT NULL,
	"looked_myself_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "pasted_reply" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"request_ref" text NOT NULL,
	"pasted_by" text NOT NULL,
	"pasted_at" timestamp (3) with time zone NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "waiting_form" (
	"person_id" text NOT NULL,
	"request_ref" text NOT NULL,
	"fingerprint" text NOT NULL,
	"form" jsonb NOT NULL,
	CONSTRAINT "waiting_form_pk" PRIMARY KEY("person_id","request_ref")
);
--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "reply_texts" text DEFAULT 'read-by-the-app' NOT NULL;--> statement-breakpoint
-- Added by hand, and so is the end of the old column: "on" stays on, and "off" stays off.
UPDATE "person" SET "reply_texts" = CASE WHEN "keeps_replies" THEN 'read-by-the-app' ELSE 'nothing' END;--> statement-breakpoint
ALTER TABLE "person" DROP COLUMN "keeps_replies";--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "history_line" integer;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "line_hash" text;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "origin" text DEFAULT 'mailbox' NOT NULL;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "for_owner_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "seen_mail" ADD COLUMN "tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "seen_mail" ADD COLUMN "is_done" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_look" ADD CONSTRAINT "mailbox_look_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pasted_reply" ADD CONSTRAINT "pasted_reply_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_form" ADD CONSTRAINT "waiting_form_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pasted_reply_person_idx" ON "pasted_reply" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reply_line_idx" ON "reply" USING btree ("person_id","request_ref","history_line","line_hash");