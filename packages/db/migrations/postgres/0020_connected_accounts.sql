CREATE TABLE "disconnected_identity" (
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"account_id" text NOT NULL,
	CONSTRAINT "disconnected_identity_issuer_subject_pk" PRIMARY KEY("issuer","subject")
);
--> statement-breakpoint
DROP INDEX "identity_account_idx";--> statement-breakpoint
ALTER TABLE "disconnected_identity" ADD CONSTRAINT "disconnected_identity_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "disconnected_identity_account_idx" ON "disconnected_identity" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_account_issuer_idx" ON "identity" USING btree ("account_id","issuer");