ALTER TABLE "session" ADD COLUMN "encrypted_refresh_token" text;--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "answered_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "asked_at" timestamp (3) with time zone;