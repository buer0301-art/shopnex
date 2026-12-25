ALTER TABLE "ai_settings" ADD COLUMN "tenant_id" text;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "image_base_url" text;--> statement-breakpoint
UPDATE "ai_settings" AS a SET "tenant_id" = s."tenant_id" FROM "shops" AS s WHERE s."id" = a."shop_id";--> statement-breakpoint
DELETE FROM "ai_settings" WHERE "tenant_id" IS NULL;--> statement-breakpoint
DELETE FROM "ai_settings" AS a USING "ai_settings" AS b WHERE a."tenant_id" = b."tenant_id" AND (a."updated_at" < b."updated_at" OR (a."updated_at" = b."updated_at" AND a."shop_id" < b."shop_id"));--> statement-breakpoint
ALTER TABLE "ai_settings" DROP CONSTRAINT "ai_settings_shop_id_shops_id_fk";--> statement-breakpoint
ALTER TABLE "ai_settings" DROP CONSTRAINT IF EXISTS "ai_settings_pkey";--> statement-breakpoint
ALTER TABLE "ai_settings" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_pkey" PRIMARY KEY ("tenant_id");--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_settings" DROP COLUMN "shop_id";
