CREATE TABLE "platform_email_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"config" jsonb NOT NULL,
	"password" text,
	"active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "platform_email_settings_singleton_check" CHECK ("platform_email_settings"."id" = 'default')
);
--> statement-breakpoint
ALTER TABLE "email_settings" ALTER COLUMN "config" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "email_settings" ADD COLUMN "provider" text DEFAULT 'platform' NOT NULL;--> statement-breakpoint
UPDATE "email_settings" SET "provider" = CASE WHEN "active" THEN 'smtp' ELSE 'off' END;--> statement-breakpoint
ALTER TABLE "email_settings" DROP COLUMN "active";--> statement-breakpoint
ALTER TABLE "email_settings" ADD CONSTRAINT "email_settings_provider_check" CHECK ("email_settings"."provider" in ('platform', 'smtp', 'off'));--> statement-breakpoint
ALTER TABLE "email_settings" ADD CONSTRAINT "email_settings_smtp_config_check" CHECK ("email_settings"."provider" <> 'smtp' or "email_settings"."config" is not null);