ALTER TABLE "identity" DROP CONSTRAINT "identity_provider_id_auth_provider_id_fk";
--> statement-breakpoint
ALTER TABLE "identity" DROP COLUMN "provider_id";