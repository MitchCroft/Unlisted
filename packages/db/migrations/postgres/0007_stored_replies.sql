CREATE TABLE "seen_mail" (
	"person_id" text NOT NULL,
	"mail" text NOT NULL,
	CONSTRAINT "seen_mail_pk" PRIMARY KEY("person_id","mail")
);
--> statement-breakpoint
DROP INDEX "reply_received_idx";--> statement-breakpoint
ALTER TABLE "reply" ALTER COLUMN "sender" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reply" ALTER COLUMN "subject" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reply" ALTER COLUMN "text" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "keeps_replies" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Changed by hand into three steps: no app has written a reply yet, but if there is one, the time for
-- which its text is kept begins when it came.
ALTER TABLE "reply" ADD COLUMN "stored_at" timestamp (3) with time zone;--> statement-breakpoint
UPDATE "reply" SET "stored_at" = "received_at";--> statement-breakpoint
ALTER TABLE "reply" ALTER COLUMN "stored_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "read_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "old_noted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "no_content_because" text;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "is_cut" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "has_attachments" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "seen_mail" ADD CONSTRAINT "seen_mail_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reply_stored_idx" ON "reply" USING btree ("stored_at");