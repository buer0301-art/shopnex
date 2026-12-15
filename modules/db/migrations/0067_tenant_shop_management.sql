ALTER TABLE "apps" ADD COLUMN "tenant_id" text;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "max_shops" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "is_primary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shops_tenant_idx" ON "shops" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shop_domains_primary_idx" ON "shop_domains" USING btree ("shop_id") WHERE "shop_domains"."is_primary" = true;--> statement-breakpoint
CREATE INDEX "tenant_members_user_idx" ON "tenant_members" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_status_check" CHECK ("shops"."status" in ('active', 'paused'));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_max_shops_check" CHECK ("tenants"."max_shops" >= 1);--> statement-breakpoint
ALTER TABLE "shop_domains" ADD CONSTRAINT "shop_domains_primary_verified_check" CHECK (not "shop_domains"."is_primary" or "shop_domains"."verified_at" is not null);
--> statement-breakpoint
-- Private registrations that predate tenancy belong to the original default tenant unless
-- their installation history identifies a different sole tenant. Never expose ambiguous
-- registrations to an unrelated tenant. Preserve their rows and keys for operator review,
-- but leave them delisted and outside every tenant's registry.
WITH ownership AS (
  SELECT a.id, count(DISTINCT s.tenant_id) AS owners, min(s.tenant_id) AS sole_owner
  FROM apps a
  LEFT JOIN app_installations i ON i.app_id = a.id
  LEFT JOIN shops s ON s.id = i.shop_id
  WHERE a.source = 'custom' AND a.tenant_id IS NULL
  GROUP BY a.id
)
UPDATE apps a SET
  tenant_id = CASE WHEN o.owners <= 1 THEN coalesce(o.sole_owner, 'default') END,
  delisted_at = CASE WHEN o.owners > 1 THEN coalesce(a.delisted_at, now()) ELSE a.delisted_at END
FROM ownership o WHERE o.id = a.id;
