CREATE TABLE "app_setting" (
	"id" text PRIMARY KEY NOT NULL,
	"how_often" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person_schedule" (
	"person_id" text PRIMARY KEY NOT NULL,
	"minute" integer NOT NULL,
	"begun_on" text NOT NULL,
	"begun_that_day" integer NOT NULL,
	"wrote_new_on" text NOT NULL,
	"job_id" text,
	"behind_since" text,
	"version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "request_doubt" (
	"person_id" text NOT NULL,
	"request_ref" text NOT NULL,
	"since" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "request_doubt_pk" PRIMARY KEY("person_id","request_ref")
);
--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "origin" text DEFAULT 'person' NOT NULL;--> statement-breakpoint
ALTER TABLE "person_schedule" ADD CONSTRAINT "person_schedule_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_doubt" ADD CONSTRAINT "request_doubt_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_one_open_of_schedule" ON "job" USING btree ("origin") WHERE "job"."origin" = 'schedule' and "job"."state" in ('queued', 'running');