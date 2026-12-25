CREATE TABLE "domain_certificates" (
	"id" text PRIMARY KEY NOT NULL,
	"hostname" text NOT NULL,
	"shop_domain_id" text,
	"platform_domain_id" text,
	"certificate_pem" text NOT NULL,
	"private_key_encrypted" text NOT NULL,
	"issuer" text,
	"subject_alt_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"valid_from" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "domain_certificates_hostname_unique" UNIQUE("hostname")
);
--> statement-breakpoint
ALTER TABLE "platform_domains" DROP CONSTRAINT "platform_domains_ssl_status_check";--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "ssl_mode" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "ssl_auto_renew" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "ssl_issuer" text;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "ssl_mode" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "ssl_auto_renew" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "ssl_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "ssl_issuer" text;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "ssl_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "ssl_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "ssl_error" text;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "cf_hostname_id" text;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "ssl_validation_records" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_domains" ADD COLUMN "updated_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "domain_certificates" ADD CONSTRAINT "domain_certificates_shop_domain_id_shop_domains_id_fk" FOREIGN KEY ("shop_domain_id") REFERENCES "public"."shop_domains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_certificates" ADD CONSTRAINT "domain_certificates_platform_domain_id_platform_domains_id_fk" FOREIGN KEY ("platform_domain_id") REFERENCES "public"."platform_domains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "domain_certificates_shop_domain_idx" ON "domain_certificates" USING btree ("shop_domain_id");--> statement-breakpoint
CREATE INDEX "domain_certificates_platform_domain_idx" ON "domain_certificates" USING btree ("platform_domain_id");--> statement-breakpoint
CREATE INDEX "domain_certificates_expires_idx" ON "domain_certificates" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "platform_domains" ADD CONSTRAINT "platform_domains_ssl_mode_check" CHECK ("platform_domains"."ssl_mode" in ('auto', 'custom'));--> statement-breakpoint
ALTER TABLE "platform_domains" ADD CONSTRAINT "platform_domains_ssl_status_check" CHECK ("platform_domains"."ssl_status" in ('unchecked', 'pending', 'valid', 'expiring', 'failed'));--> statement-breakpoint
ALTER TABLE "shop_domains" ADD CONSTRAINT "shop_domains_ssl_mode_check" CHECK ("shop_domains"."ssl_mode" in ('auto', 'custom'));--> statement-breakpoint
ALTER TABLE "shop_domains" ADD CONSTRAINT "shop_domains_ssl_status_check" CHECK ("shop_domains"."ssl_status" in ('pending', 'valid', 'expiring', 'failed'));