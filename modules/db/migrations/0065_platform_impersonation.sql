CREATE TABLE "platform_impersonation_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"source_session_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"shop_id" text NOT NULL,
	"source_app" text DEFAULT 'platform' NOT NULL,
	"source_origin" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"consumed_at" timestamp,
	"session_token_hash" text,
	"session_expires_at" timestamp,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "platform_impersonation_grants_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "platform_impersonation_grants_session_token_hash_unique" UNIQUE("session_token_hash")
);
--> statement-breakpoint
ALTER TABLE "platform_impersonation_grants" ADD CONSTRAINT "platform_impersonation_grants_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_impersonation_grants" ADD CONSTRAINT "platform_impersonation_grants_source_session_id_session_id_fk" FOREIGN KEY ("source_session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_impersonation_grants" ADD CONSTRAINT "platform_impersonation_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_impersonation_grants" ADD CONSTRAINT "platform_impersonation_grants_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;