// Every environment variable the ShopNex server reads (modules/*/src and apps/admin-ui/src), with what the docs
// say about it. The Configuration page is generated from this. tests/env-vars.test.ts fails when code reads a
// variable that is not listed here, or a listed one is no longer read, so the page cannot drift from the code.

export interface EnvVar {
  /** Name, or a pattern like `<NAME>_APP_INTERNAL_URL` (never matched against the code) */
  name: string
  required: boolean
  /** What it falls back to, when that is worth saying */
  default?: string
  /** Markdown */
  description: string
}

export const ENV_VARS: EnvVar[] = [
  {
    name: 'DATABASE_URL',
    required: true,
    description:
      'PostgreSQL connection string. `pglite:<directory>` (or `pglite:memory`) runs an embedded PGlite database inside the server instead, migrated at start: for trying ShopNex out on one machine, not for production.',
  },
  {
    name: 'SHOPNEX_MIGRATIONS_DIR',
    required: false,
    description:
      'Folder with the database migrations (the one that holds `meta/_journal.json`). Read when the server migrates the database itself at start: the embedded database (`pglite:`), or PostgreSQL with `SHOPNEX_AUTO_MIGRATE`. Found automatically when the server runs from the repository.',
  },
  {
    name: 'SHOPNEX_AUTO_MIGRATE',
    required: false,
    default: 'false',
    description:
      "Set to `true` to apply the database migrations at start on PostgreSQL, as the embedded database always does. Run one server at a time with it (there is no lock between servers). `npx create-shopnex` sets it. Otherwise migrate with `pnpm db:migrate` or the deploy's migration step.",
  },
  {
    name: 'SHOPNEX_DB_GUARD',
    required: false,
    default: 'throw',
    description:
      'Only for the embedded database (`pglite:`), which has one connection. A query, or a new transaction, sent on the shared database handle while a transaction is open would wait for that transaction for ever and freeze the shop. `throw` (the default) fails it at once with an error that says where the outer transaction was opened, `warn` logs it and carries on, `off` turns the check off. Report such an error as a bug; PostgreSQL is not affected.',
  },
  {
    name: 'LOG_LEVEL',
    required: false,
    default: 'info',
    description:
      'How much the server logs: `trace`, `debug`, `info`, `warn`, `error`, `fatal` or `silent`. Modules that log through `@shopnex/log` (payments and email so far) follow it; the others still write straight to the console.',
  },
  {
    name: 'LOG_FORMAT',
    required: false,
    default: 'text',
    description:
      'Set to `json` to write one JSON line per log entry, with the keys of pino (`level` as a number, `time` in milliseconds, `pid`, `hostname`, `name`, `msg` and your fields), for a log collector. Otherwise entries are readable text like `[payments] ERROR message key=value`.',
  },
  {
    name: 'SHOPNEX_SECRET',
    required: true,
    description:
      "Long random string. Signs sessions, encrypts provider keys at rest and signs preview links. Generated into `/data` when unset. Keep it: stored keys can't be read without it.",
  },
  {
    name: 'BETTER_AUTH_SECRET',
    required: false,
    default: 'derived from `SHOPNEX_SECRET`',
    description: 'Signs sessions. Set it only to keep the sessions of an install that already uses it.',
  },
  {
    name: 'APP_URL',
    required: true,
    description:
      'Public origin of the app, e.g. `https://shop.example.com`. Also used in hosted checkout links and OAuth callbacks.',
  },
  {
    name: 'PLATFORM_URL',
    required: false,
    description:
      'Public origin of the independent Platform app. Required to issue and consume shop impersonation credentials. APP_URL identifies the receiving tenant admin.',
  },
  {
    name: 'BETTER_AUTH_URL',
    required: false,
    description: 'The old name of `APP_URL`, still read when `APP_URL` is unset.',
  },
  {
    name: 'TENANCY_MODE',
    required: false,
    default: 'single',
    description: '`single` or `multi`. See [Tenancy](/docs/concepts/tenancy).',
  },
  { name: 'DEFAULT_SHOP_NAME', required: false, default: 'My Shop', description: 'Name of the default shop.' },
  {
    name: 'OPEN_SIGNUP',
    required: false,
    default: 'false',
    description:
      '`true` lets anyone create an account and a shop at `/admin/signup`. Multi-shop mode only. See [Tenancy](/docs/concepts/tenancy).',
  },
  {
    name: 'ROOT_DOMAIN',
    required: false,
    description:
      'Initial pending Platform root domain for multi-shop mode. Used only when no domain is configured. Verify and activate it in Platform before subdomains become available.',
  },
  {
    name: 'PLATFORM_PUBLIC_INGRESS',
    required: false,
    description:
      'Public IP address or CNAME target of the edge ingress (e.g. `shops.example.com` behind Cloudflare for SaaS). Platform compares wildcard DNS with this entry and shows it to merchants setting up CNAME/ALIAS records.',
  },
  {
    name: 'DIRECT_PUBLIC_INGRESS',
    required: false,
    description:
      'Unproxied public IPv4 address or direct hostname of the origin server. Shown to merchants whose DNS registrar only supports `A` records on apex domains or who upload custom SSL certificates served directly by the origin Caddy gateway.',
  },
  {
    name: 'CLOUDFLARE_ZONE_ID',
    required: false,
    description:
      'Cloudflare Zone ID for Cloudflare for SaaS custom hostnames (configure together with `CLOUDFLARE_API_TOKEN`). When set, custom storefront domains automatically register for edge SSL issuance and renewal.',
  },
  {
    name: 'CLOUDFLARE_API_TOKEN',
    required: false,
    description:
      'Cloudflare API token with `SSL and Certificates: Edit` permission for managing Cloudflare for SaaS custom hostnames.',
  },
  {
    name: 'CLOUDFLARE_CUSTOM_CERT_ENABLED',
    required: false,
    default: 'false',
    description:
      'Set to `true` on Cloudflare Enterprise zones to upload merchant custom SSL certificates directly to Cloudflare Custom Hostnames instead of serving them from the origin Caddy gateway.',
  },
  {
    name: 'CERTS_DIR',
    required: false,
    default: '.data/certs',
    description:
      'Directory where uploaded custom SSL certificates and Caddy TLS config fragments are written (`/data/certs` in Docker). Keep it on a persistent volume or let ShopNex re-materialize it from PostgreSQL at start.',
  },
  {
    name: 'SIGNUP_RATE_PER_IP',
    required: false,
    default: '5',
    description: 'Open sign-ups allowed per hour from one visitor address.',
  },
  {
    name: 'SIGNUP_RATE_GLOBAL',
    required: false,
    default: '200',
    description: 'Open sign-ups allowed per hour for everyone together.',
  },
  {
    name: 'CLIENT_IP_HEADER',
    required: false,
    default: 'x-forwarded-for',
    description:
      "The request header that carries the visitor's address, for the sign-up limits: `cf-connecting-ip` behind Cloudflare. Without an address only the global cap applies.",
  },
  { name: 'GOOGLE_CLIENT_ID', required: false, description: 'Enables Google sign-in (with `GOOGLE_CLIENT_SECRET`).' },
  { name: 'GOOGLE_CLIENT_SECRET', required: false, description: 'Enables Google sign-in (with `GOOGLE_CLIENT_ID`).' },
  { name: 'GITHUB_CLIENT_ID', required: false, description: 'Enables GitHub sign-in (with `GITHUB_CLIENT_SECRET`).' },
  { name: 'GITHUB_CLIENT_SECRET', required: false, description: 'Enables GitHub sign-in (with `GITHUB_CLIENT_ID`).' },
  {
    name: 'STOREFRONT_URL',
    required: false,
    description:
      'Storefront origin used when no Storefront URL is saved in Settings (single-shop installs only). `pnpm dev` sets it to the bundled storefront.',
  },
  {
    name: 'PLATFORM_S3_ENDPOINT',
    required: false,
    description: 'S3-compatible platform bucket endpoint for shops without a private bucket. Configure all five platform storage values together.',
  },
  { name: 'PLATFORM_S3_BUCKET', required: false, description: 'Shared platform bucket. Keys use the tenant and shop IDs.' },
  { name: 'PLATFORM_S3_ACCESS_KEY_ID', required: false, description: 'Access key ID for platform storage.' },
  { name: 'PLATFORM_S3_SECRET_ACCESS_KEY', required: false, description: 'Secret key used by the server for platform storage.' },
  { name: 'PLATFORM_S3_PUBLIC_URL', required: false, description: 'Public URL or CDN base for the platform bucket.' },
  { name: 'PLATFORM_S3_REGION', required: false, default: 'auto', description: 'Signing region for the platform bucket.' },
  { name: 'PLATFORM_S3_FORCE_PATH_STYLE', required: false, default: 'true', description: 'Set to false for bucket subdomains.' },
  {
    name: 'FILES_DIR',
    required: false,
    default: '.data/files',
    description:
      'Local storage when neither shop nor platform S3 is configured. The Docker image defaults it to `/data/files` (the volume); keep it on a volume or use S3, or uploads are lost when the container is recreated.',
  },
  {
    name: 'MARKETPLACE_URL',
    required: false,
    default: 'https://apps.shopnex.ai',
    description: 'App Marketplace instances connect to.',
  },
  {
    name: 'STRIPE_APP_URL',
    required: false,
    description:
      'Public URL of the bundled Stripe app, e.g. `https://stripe.example.com`. Under Docker set it on the `stripe` service (the app announces it to ShopNex); defaults to `https://stripe.<DOMAIN>` when `DOMAIN` is set in the deploy compose file, else `http://localhost:4600`. Without Docker, set it on ShopNex too.',
  },
  {
    name: 'CJ_DROPSHIPPING_APP_URL',
    required: false,
    description:
      "Public URL of the optional CJ Dropshipping app. Under Docker set it on the app's own service (custom domain); ShopNex finds the app itself; defaults to `https://cj.<DOMAIN>` when `DOMAIN` is set in the deploy compose file. Without Docker, set it on ShopNex too.",
  },
  {
    name: 'PAYPAL_APP_URL',
    required: false,
    description:
      'Public URL of the optional PayPal app (`apps/paypal`, port 5300). Set it on ShopNex to make the app installable; under Docker set it on the `paypal` service (defaults to `https://paypal.<DOMAIN>` when `DOMAIN` is set in the deploy compose file). PayPal calls this app for every payment and refund event, so it must be reachable from the internet over https. The app also reads `PAYPAL_APP_KEY`; the PayPal keys themselves are entered in the admin, not here.',
  },
  {
    name: 'SHIPPO_APP_URL',
    required: false,
    description: 'Public URL of the optional Shippo app. Set it on ShopNex to make the app installable.',
  },
  {
    name: 'REVIEWS_APP_URL',
    required: false,
    description:
      'Public URL of the optional Reviews app (`apps/reviews`, port 5100). Set it on ShopNex to make the app installable; under Docker set it on the `reviews` service (defaults to `https://reviews.<DOMAIN>` when `DOMAIN` is set in the deploy compose file). The app also reads `REVIEWS_APP_KEY`, `APP_DATABASE_URL` (its reviews live in a schema of their own, `app_reviews`, of that Postgres; defaults to `DATABASE_URL` when that is Postgres) and `CLIENT_IP_HEADER` (the header carrying the visitor address behind a proxy, for its rate limits).',
  },
  {
    name: 'SHOPNEX_BUNDLED_APPS',
    required: false,
    description:
      'Set to `docker` and ShopNex looks for the bundled apps at their Compose service names (`stripe:4600`, `cj-dropshipping:4700`); each app announces its own public URL. The Compose files set it.',
  },
  {
    name: '<NAME>_APP_INTERNAL_URL',
    required: false,
    description:
      "For other networks: the address ShopNex's server uses to reach an app whose public URL it cannot reach, e.g. `STRIPE_APP_INTERNAL_URL=http://stripe:4600`. Apps use `SHOPNEX_INTERNAL_URL` for calls back to ShopNex.",
  },
  {
    name: 'SHOPNEX_UPDATE_CHECK',
    required: false,
    description:
      "Set to `false` to stop super admins' dashboards asking GitHub for new releases. Updates are never applied automatically.",
  },
]

/** Read by the server but set by the Docker image or the release process, not by operators */
export const INTERNAL_ENV_VARS = [
  'NODE_ENV',
  'APP_VERSION',
  'SHOPNEX_UPDATER_DIR',
  'CADDY_ADMIN_URL',
  'CADDYFILE_PATH',
  'ALLOW_FAKE_IP_PROXY',
] as const
