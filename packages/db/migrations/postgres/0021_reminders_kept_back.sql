CREATE TABLE "reminder_kept_back" (
	"person_id" text NOT NULL,
	"request_ref" text NOT NULL,
	"reason" text NOT NULL,
	"since" timestamp (3) with time zone NOT NULL,
	"checksum" text NOT NULL,
	CONSTRAINT "reminder_kept_back_pk" PRIMARY KEY("person_id","request_ref","reason")
);
--> statement-breakpoint
ALTER TABLE "reminder_kept_back" ADD CONSTRAINT "reminder_kept_back_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;