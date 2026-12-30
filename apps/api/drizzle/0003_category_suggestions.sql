CREATE TYPE "public"."suggestion_status" AS ENUM('pending', 'accepted', 'removed');--> statement-breakpoint
CREATE TABLE "category_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" "suggestion_status" DEFAULT 'pending' NOT NULL,
	"suggested_by" uuid,
	"category_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_suggested_by_users_id_fk" FOREIGN KEY ("suggested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "category_suggestions_pending_name_idx" ON "category_suggestions" USING btree (lower("name")) WHERE "category_suggestions"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "category_suggestions_status_idx" ON "category_suggestions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "category_suggestions_user_idx" ON "category_suggestions" USING btree ("suggested_by","created_at");