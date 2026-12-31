ALTER TABLE "event" ADD COLUMN "job_id" text;--> statement-breakpoint
ALTER TABLE "notification_channel" ADD COLUMN "failed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "notification_channel" ADD COLUMN "failure" text;--> statement-breakpoint
CREATE UNIQUE INDEX "event_once_per_job" ON "event" USING btree ("person_id","kind","job_id");