CREATE TABLE "allowed_mail_server" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "allowed_mail_server_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"use" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "allowed_mail_server_idx" ON "allowed_mail_server" USING btree ("host","port","use");