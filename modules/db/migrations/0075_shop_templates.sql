CREATE TABLE "shop_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"source" text DEFAULT 'custom' NOT NULL,
	"base_theme_id" text NOT NULL,
	"name" text NOT NULL,
	"category" text DEFAULT 'general' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"screenshot_url" text,
	"preview_url" text,
	"source_shop_id" text,
	"status" text DEFAULT 'active' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "shop_templates_slug_unique" UNIQUE("slug"),
	CONSTRAINT "shop_templates_source_check" CHECK ("shop_templates"."source" in ('builtin', 'custom')),
	CONSTRAINT "shop_templates_status_check" CHECK ("shop_templates"."status" in ('active', 'disabled')),
	CONSTRAINT "shop_templates_default_active_check" CHECK (not "shop_templates"."is_default" or "shop_templates"."status" = 'active')
);
--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "template_id" text;--> statement-breakpoint
ALTER TABLE "shop_templates" ADD CONSTRAINT "shop_templates_source_shop_id_shops_id_fk" FOREIGN KEY ("source_shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shop_templates_default_idx" ON "shop_templates" USING btree ("is_default") WHERE "shop_templates"."is_default" = true;--> statement-breakpoint
CREATE INDEX "shop_templates_status_sort_idx" ON "shop_templates" USING btree ("status","sort_order");