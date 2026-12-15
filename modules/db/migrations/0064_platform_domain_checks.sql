ALTER TABLE "platform_domains" ADD COLUMN "verification_error" text;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "dns_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "dns_status" text DEFAULT 'unchecked' NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "dns_result" jsonb;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "ssl_status" text DEFAULT 'unchecked' NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "ssl_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD COLUMN "ssl_error" text;--> statement-breakpoint
ALTER TABLE "platform_domains" ADD CONSTRAINT "platform_domains_dns_status_check" CHECK ("platform_domains"."dns_status" in ('unchecked', 'valid', 'failed'));--> statement-breakpoint
ALTER TABLE "platform_domains" ADD CONSTRAINT "platform_domains_ssl_status_check" CHECK ("platform_domains"."ssl_status" in ('unchecked', 'valid', 'expiring', 'failed'));