CREATE TABLE "account_link" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"purpose" text NOT NULL,
	"account_id" text,
	"email" text,
	"sent_by_mail" boolean NOT NULL,
	"made_by" text,
	"made_at" timestamp (3) with time zone NOT NULL,
	"ends_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD COLUMN "address_known_by" text DEFAULT 'nobody' NOT NULL;--> statement-breakpoint
ALTER TABLE "account_link" ADD CONSTRAINT "account_link_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_link" ADD CONSTRAINT "account_link_made_by_account_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_link_token_idx" ON "account_link" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "account_link_account_idx" ON "account_link" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "account_link_ends_idx" ON "account_link" USING btree ("ends_at");
