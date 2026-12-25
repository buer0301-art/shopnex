CREATE TABLE "shop_tracking_settings" (
	"shop_id" text PRIMARY KEY NOT NULL,
	"first_party_enabled" boolean DEFAULT true NOT NULL,
	"ga4_measurement_id" text,
	"meta_pixel_id" text,
	"tiktok_pixel_id" text,
	"retention_days" integer DEFAULT 180 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "shop_tracking_settings_retention_check" CHECK ("shop_tracking_settings"."retention_days" in (90, 180, 365))
);
--> statement-breakpoint
CREATE TABLE "storefront_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"event_type" text NOT NULL,
	"visitor_id" text NOT NULL,
	"session_id" text NOT NULL,
	"path" text NOT NULL,
	"page_type" text,
	"product_id" uuid,
	"product_handle" text,
	"variant_id" uuid,
	"cart_id" uuid,
	"order_id" uuid,
	"search_query" text,
	"search_results" integer,
	"value_cents" integer,
	"currency" text,
	"quantity" integer,
	"referrer_host" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"device_type" text NOT NULL,
	"occurred_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "storefront_events_type_check" CHECK ("storefront_events"."event_type" in ('page_view', 'view_item', 'view_collection', 'search', 'add_to_cart', 'remove_from_cart', 'begin_checkout', 'order_placed', 'purchase')),
	CONSTRAINT "storefront_events_device_check" CHECK ("storefront_events"."device_type" in ('desktop', 'tablet', 'mobile'))
);
--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "analytics_context" jsonb;--> statement-breakpoint
ALTER TABLE "shop_tracking_settings" ADD CONSTRAINT "shop_tracking_settings_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_events" ADD CONSTRAINT "storefront_events_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "storefront_events_shop_occurred_type_idx" ON "storefront_events" USING btree ("shop_id","occurred_at","event_type");--> statement-breakpoint
CREATE INDEX "storefront_events_shop_type_occurred_idx" ON "storefront_events" USING btree ("shop_id","event_type","occurred_at");--> statement-breakpoint
CREATE INDEX "storefront_events_shop_product_occurred_idx" ON "storefront_events" USING btree ("shop_id","product_id","occurred_at");--> statement-breakpoint
CREATE INDEX "storefront_events_shop_session_idx" ON "storefront_events" USING btree ("shop_id","session_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "storefront_events_purchase_order_uniq" ON "storefront_events" USING btree ("shop_id","order_id") WHERE "storefront_events"."event_type" = 'purchase' and "storefront_events"."order_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "storefront_events_placed_order_uniq" ON "storefront_events" USING btree ("shop_id","order_id") WHERE "storefront_events"."event_type" = 'order_placed' and "storefront_events"."order_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "storefront_events_checkout_cart_uniq" ON "storefront_events" USING btree ("shop_id","cart_id","session_id") WHERE "storefront_events"."event_type" = 'begin_checkout' and "storefront_events"."cart_id" is not null;