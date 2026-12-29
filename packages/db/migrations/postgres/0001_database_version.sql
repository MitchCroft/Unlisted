CREATE TABLE "database_version" (
	"version" integer PRIMARY KEY NOT NULL,
	"app_version" text,
	"applied_at" timestamp (3) with time zone
);
