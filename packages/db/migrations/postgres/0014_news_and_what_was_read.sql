CREATE TABLE "untold_news" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "untold_news_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"person_id" text NOT NULL,
	"job_id" text NOT NULL,
	"started_at" timestamp (3) with time zone,
	"happened" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "read_model" ADD COLUMN "read_from" text;--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "last_letter_id" text;--> statement-breakpoint
ALTER TABLE "untold_news" ADD CONSTRAINT "untold_news_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "untold_news_person_idx" ON "untold_news" USING btree ("person_id");