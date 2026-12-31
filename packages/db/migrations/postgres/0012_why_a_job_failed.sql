ALTER TABLE "job" ADD COLUMN "failure" text;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "told_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "job_untold_idx" ON "job" USING btree ("finished_at") WHERE "job"."failure" is not null and "job"."told_at" is null;