CREATE TABLE "platform_storage_backends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" text NOT NULL,
	"config" jsonb NOT NULL,
	"secret_access_key" text NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"public_ingress" text,
	"direct_ingress" text,
	"cloudflare_zone_id" text,
	"cloudflare_api_token_encrypted" text,
	"cloudflare_custom_cert_enabled" boolean,
	"origin_cert_pem" text,
	"origin_key_encrypted" text,
	"origin_cert_issuer" text,
	"origin_cert_expires_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "platform_settings_singleton_check" CHECK ("platform_settings"."id" = 'default')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "platform_storage_backends_fingerprint_idx" ON "platform_storage_backends" USING btree ("fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_storage_backends_active_idx" ON "platform_storage_backends" USING btree ("active") WHERE "platform_storage_backends"."active" = true;