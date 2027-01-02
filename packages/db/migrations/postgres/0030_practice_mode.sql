CREATE TABLE "practice_mode" (
	"id" integer PRIMARY KEY NOT NULL,
	"round" text NOT NULL,
	"since" timestamp (3) with time zone NOT NULL,
	"side" text NOT NULL,
	CONSTRAINT "practice_mode_one_row_check" CHECK ("practice_mode"."id" = 1),
	CONSTRAINT "practice_mode_side_check" CHECK ("practice_mode"."side" in ('real', 'copy'))
);
