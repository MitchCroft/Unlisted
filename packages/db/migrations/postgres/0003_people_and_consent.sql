CREATE TABLE "consent" (
	"person_id" text NOT NULL,
	"number" integer NOT NULL,
	"profile_version" integer NOT NULL,
	"given_by" text NOT NULL,
	"given_at" timestamp (3) with time zone NOT NULL,
	"given_for" text NOT NULL,
	"wording" text NOT NULL,
	CONSTRAINT "consent_pk" PRIMARY KEY("person_id","number"),
	CONSTRAINT "consent_given_for_check" CHECK ("consent"."given_for" in ('self', 'guardian'))
);
--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "full_name" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "other_emails" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "reply_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "region" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "profile_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "starting_set" text DEFAULT 'people-search' NOT NULL;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "folder_made_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "consent" ADD CONSTRAINT "consent_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Written by hand, because drizzle-kit knows no triggers. A consent never changes, and goes only
-- when the person does: by then the person is not there any more.
CREATE FUNCTION "consent_not_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'A consent cannot be changed';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "consent_not_changed" BEFORE UPDATE ON "consent"
FOR EACH ROW EXECUTE FUNCTION "consent_not_changed"();
--> statement-breakpoint
CREATE FUNCTION "consent_not_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF EXISTS (SELECT 1 FROM "public"."person" WHERE "id" = OLD."person_id") THEN
		RAISE EXCEPTION 'A consent cannot be deleted while the person is there';
	END IF;
	RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "consent_not_deleted" BEFORE DELETE ON "consent"
FOR EACH ROW EXECUTE FUNCTION "consent_not_deleted"();
