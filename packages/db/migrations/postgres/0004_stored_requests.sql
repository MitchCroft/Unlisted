CREATE TABLE "letter" (
	"person_id" text NOT NULL,
	"status" text NOT NULL,
	"number" integer NOT NULL,
	"request_ref" text NOT NULL,
	"follow_up" text,
	"kind" text NOT NULL,
	"broker_name" text NOT NULL,
	"recipient" text,
	"subject" text,
	"sent_at" timestamp (3) with time zone,
	"by_hand_only" boolean DEFAULT false NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "letter_pk" PRIMARY KEY("person_id","status","number"),
	CONSTRAINT "letter_status_check" CHECK ("letter"."status" in ('waiting', 'sent'))
);
--> statement-breakpoint
CREATE TABLE "read_model" (
	"person_id" text PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"read_at" timestamp (3) with time zone,
	"fingerprint" text
);
--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "broker_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "own_phone_company" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "via" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "law" text;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "reminder_after_days" integer;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "answer" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "reminder" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "reminded_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "notice_due_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "send_refused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "by_hand_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "last_event" text;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "their_ref" text;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "bounced_to" text;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "form_text" text;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "log" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "checksum" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "letter" ADD CONSTRAINT "letter_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_model" ADD CONSTRAINT "read_model_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "letter_request_idx" ON "letter" USING btree ("person_id","request_ref");