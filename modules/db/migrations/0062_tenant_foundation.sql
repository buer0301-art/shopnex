CREATE TABLE "tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"suspended_at" timestamp,
	"archived_at" timestamp,
	CONSTRAINT "tenants_slug_unique" UNIQUE("slug"),
	CONSTRAINT "tenants_status_check" CHECK ("tenants"."status" in ('active', 'suspended', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "admin_audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_user_id" text,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"tenant_id" text,
	"shop_id" text,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_domains" (
	"id" text PRIMARY KEY NOT NULL,
	"root_domain" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"verification_token" text DEFAULT gen_random_uuid()::text NOT NULL,
	"verified_at" timestamp,
	"ssl_checked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "platform_domains_root_domain_unique" UNIQUE("root_domain"),
	CONSTRAINT "platform_domains_status_check" CHECK ("platform_domains"."status" in ('pending', 'verified', 'disabled')),
	CONSTRAINT "platform_domains_primary_verified_check" CHECK (not "platform_domains"."is_primary" or "platform_domains"."status" = 'verified')
);
--> statement-breakpoint
CREATE TABLE "tenant_members" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_members_role_check" CHECK ("tenant_members"."role" in ('owner', 'admin', 'member'))
);
--> statement-breakpoint
INSERT INTO "tenants" ("id", "name", "slug") VALUES ('default', 'Default tenant', 'default') ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "tenant_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "subdomain" text;
--> statement-breakpoint
-- Preserve every already-valid slug before allocating replacements, including collisions with generated names.
UPDATE "shops" SET "subdomain" = "slug"
WHERE "slug" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
  AND "slug" NOT IN ('admin', 'api', 'app', 'apps', 'assets', 'billing', 'blog', 'cdn', 'checkout',
    'dashboard', 'default', 'docs', 'email', 'ftp', 'help', 'login', 'mail', 'marketplace', 'platform',
    'signup', 'smtp', 'static', 'status', 'stripe', 'support', 'www');
--> statement-breakpoint
DO $$
DECLARE
  shop record;
  candidate text;
  suffix integer;
BEGIN
  FOR shop IN SELECT id, slug FROM shops WHERE subdomain IS NULL ORDER BY id LOOP
    candidate := 'shop-' || md5(shop.id);
    suffix := 0;
    WHILE EXISTS (SELECT 1 FROM shops WHERE subdomain = candidate) LOOP
      suffix := suffix + 1;
      candidate := 'shop-' || md5(shop.id) || '-' || suffix;
    END LOOP;
    UPDATE shops SET subdomain = candidate WHERE id = shop.id;
    RAISE NOTICE 'Shop %: legacy slug % assigned subdomain %', shop.id, shop.slug, candidate;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "shops" ALTER COLUMN "subdomain" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "shops" ALTER COLUMN "subdomain" SET DEFAULT 'shop-' || replace(gen_random_uuid()::text, '-', '');--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_members" ADD CONSTRAINT "tenant_members_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_members" ADD CONSTRAINT "tenant_members_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_audit_logs_tenant_created_idx" ON "admin_audit_logs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_domains_primary_idx" ON "platform_domains" USING btree ("is_primary") WHERE "platform_domains"."is_primary" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_members_tenant_user_idx" ON "tenant_members" USING btree ("tenant_id","user_id");--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_subdomain_unique" UNIQUE("subdomain");
--> statement-breakpoint
-- Tenant membership never inherits a shop owner/admin role. The platform assigns the tenant owner explicitly.
INSERT INTO "tenant_members" ("id", "tenant_id", "user_id", "role", "created_at")
SELECT gen_random_uuid()::text, s.tenant_id, sm.user_id, 'member', min(sm.created_at)
FROM shop_members sm INNER JOIN shops s ON s.id = sm.shop_id
GROUP BY s.tenant_id, sm.user_id
ON CONFLICT (tenant_id, user_id) DO NOTHING;
