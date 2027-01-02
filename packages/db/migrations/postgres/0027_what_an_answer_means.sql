ALTER TABLE "reply" ADD COLUMN "meaning" text;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "meaning_by" text;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "meaning_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "meaning_checksum" text;