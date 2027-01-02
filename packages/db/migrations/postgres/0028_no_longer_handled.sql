CREATE TABLE "request_not_covered" (
	"person_id" text NOT NULL,
	"request_ref" text NOT NULL,
	CONSTRAINT "request_not_covered_pk" PRIMARY KEY("person_id","request_ref")
);
--> statement-breakpoint
ALTER TABLE "request_view" ADD COLUMN "no_longer_handled" text;--> statement-breakpoint
ALTER TABLE "request_not_covered" ADD CONSTRAINT "request_not_covered_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;