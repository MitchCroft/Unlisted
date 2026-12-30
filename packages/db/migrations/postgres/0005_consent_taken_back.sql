CREATE TABLE "consent_taken_back" (
	"person_id" text NOT NULL,
	"number" integer NOT NULL,
	"taken_back_by" text NOT NULL,
	"taken_back_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "consent_taken_back_pk" PRIMARY KEY("person_id","number")
);
--> statement-breakpoint
CREATE TABLE "person_permission" (
	"person_id" text NOT NULL,
	"account_id" text NOT NULL,
	"permission" text NOT NULL,
	CONSTRAINT "person_permission_pk" PRIMARY KEY("person_id","account_id","permission")
);
--> statement-breakpoint
ALTER TABLE "consent_taken_back" ADD CONSTRAINT "consent_taken_back_consent_fk" FOREIGN KEY ("person_id","number") REFERENCES "consent"("person_id","number") ON DELETE cascade ON UPDATE no action;
-- Changed by hand: without "public". An upgrade made "consent" in the first schema of the search path of
-- that database, which can be another one, so it has to be found the way the app finds it.
--> statement-breakpoint
ALTER TABLE "person_permission" ADD CONSTRAINT "person_permission_share_fk" FOREIGN KEY ("person_id","account_id") REFERENCES "public"."person_access"("person_id","account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Written by hand, because drizzle-kit knows no triggers. As for a consent: what says that one was
-- taken back never changes, and goes only when the person does.
CREATE FUNCTION "consent_taken_back_not_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'That a consent was taken back cannot be changed';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "consent_taken_back_not_changed" BEFORE UPDATE ON "consent_taken_back"
FOR EACH ROW EXECUTE FUNCTION "consent_taken_back_not_changed"();
--> statement-breakpoint
CREATE FUNCTION "consent_taken_back_not_deleted"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF EXISTS (SELECT 1 FROM "public"."person" WHERE "id" = OLD."person_id") THEN
		RAISE EXCEPTION 'That a consent was taken back cannot be deleted while the person is there';
	END IF;
	RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "consent_taken_back_not_deleted" BEFORE DELETE ON "consent_taken_back"
FOR EACH ROW EXECUTE FUNCTION "consent_taken_back_not_deleted"();
