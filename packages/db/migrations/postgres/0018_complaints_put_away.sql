CREATE TABLE "complaint_put_away" (
	"person_id" text NOT NULL,
	"request_ref" text NOT NULL,
	"about" text NOT NULL,
	CONSTRAINT "complaint_put_away_pk" PRIMARY KEY("person_id","request_ref")
);
--> statement-breakpoint
ALTER TABLE "complaint_put_away" ADD CONSTRAINT "complaint_put_away_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE cascade ON UPDATE no action;