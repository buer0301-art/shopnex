CREATE TABLE "shop_theme_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"theme_id" uuid NOT NULL,
	"document" jsonb NOT NULL,
	"files" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"published_by" text,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shop_theme_revisions" ADD CONSTRAINT "shop_theme_revisions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_theme_revisions" ADD CONSTRAINT "shop_theme_revisions_theme_id_shop_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."shop_themes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shop_theme_revisions_theme_idx" ON "shop_theme_revisions" USING btree ("shop_id","theme_id","created_at");