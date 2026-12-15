import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'

const folder = join(import.meta.dirname, '../migrations')
const TAG = '0062_tenant_foundation'

test('tenant migration preserves legacy shop grants and data, handles invalid slugs, rolls back and can be retried', async () => {
  const journal = JSON.parse(await readFile(join(folder, 'meta/_journal.json'), 'utf8')) as {
    entries: { tag: string }[]
  }
  const at = journal.entries.findIndex((entry) => entry.tag === TAG)
  assert.ok(at > 0)
  const migrationFolder = await mkdtemp(join(tmpdir(), 'shopnex-tenant-migration-'))
  const client = new PGlite({ extensions: { pg_trgm } })
  const db = drizzle({ client })
  try {
    await cp(folder, migrationFolder, { recursive: true })
    const setJournal = (end: number) =>
      writeFile(
        join(migrationFolder, 'meta/_journal.json'),
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, end) }),
      )
    await setJournal(at)
    await migrate(db, { migrationsFolder: migrationFolder })
    await client.exec(`
      INSERT INTO "user" (id, name, email) VALUES ('alice', 'Alice', 'alice@example.test'), ('bob', 'Bob', 'bob@example.test');
      INSERT INTO shops (id, name, slug) VALUES
        ('valid', 'Valid', 'fashion'), ('invalid', 'Invalid', 'Bad Name!'),
        ('reserved', 'Reserved', 'platform'), ('long', 'Long', repeat('a', 64)),
        ('collision', 'Collision', 'shop-' || md5('invalid'));
      INSERT INTO shop_members (id, shop_id, user_id, role) VALUES
        ('alice-shop', 'valid', 'alice', 'owner'), ('bob-shop', 'invalid', 'bob', 'admin');
      INSERT INTO products (shop_id, slug, title, price_cents) VALUES ('valid', 'product', 'Product', 100);
      INSERT INTO shop_domains (id, shop_id, domain, verification_token, verified_at)
        VALUES ('domain', 'valid', 'custom.example.test', 'existing-token', now());
    `)
    const membersBefore = (await client.query('SELECT * FROM shop_members ORDER BY id')).rows
    const productsBefore = (await client.query('SELECT * FROM products')).rows
    const domainsBefore = (await client.query('SELECT * FROM shop_domains')).rows
    await client.exec(`
      CREATE FUNCTION refuse_tenant_migration() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Migration test failure'; END $$;
      CREATE TRIGGER refuse_tenant_migration BEFORE UPDATE ON shops FOR EACH ROW EXECUTE FUNCTION refuse_tenant_migration();
    `)
    await setJournal(at + 1)
    await assert.rejects(migrate(db, { migrationsFolder: migrationFolder }))
    assert.equal((await client.query("SELECT to_regclass('tenants') AS name")).rows[0]!.name, null)
    assert.equal(
      (
        await client.query(
          "SELECT count(*)::int AS count FROM information_schema.columns WHERE table_name = 'shops' AND column_name = 'tenant_id'",
        )
      ).rows[0]!.count,
      0,
    )
    await client.exec('DROP TRIGGER refuse_tenant_migration ON shops; DROP FUNCTION refuse_tenant_migration();')
    await migrate(db, { migrationsFolder: migrationFolder })

    const shops = (
      await client.query<{ id: string; slug: string; subdomain: string; tenant_id: string }>(
        'SELECT id, slug, subdomain, tenant_id FROM shops ORDER BY id',
      )
    ).rows
    assert.ok(shops.every((shop) => shop.tenant_id === 'default'))
    assert.equal(shops.find((shop) => shop.id === 'valid')!.subdomain, 'fashion')
    assert.equal(shops.find((shop) => shop.id === 'invalid')!.slug, 'Bad Name!')
    assert.ok(shops.find((shop) => shop.id === 'invalid')!.subdomain.endsWith('-1'))
    assert.equal(new Set(shops.map((shop) => shop.subdomain)).size, shops.length)
    const { isSubdomainSlug } = await import('../../tenancy/src/subdomains')
    assert.ok(shops.every((shop) => isSubdomainSlug(shop.subdomain)))
    assert.deepEqual((await client.query('SELECT * FROM shop_members ORDER BY id')).rows, membersBefore)
    assert.deepEqual((await client.query('SELECT * FROM products')).rows, productsBefore)
    assert.deepEqual((await client.query('SELECT * FROM shop_domains')).rows, domainsBefore)
    assert.deepEqual((await client.query('SELECT user_id, role FROM tenant_members ORDER BY user_id')).rows, [
      { user_id: 'alice', role: 'member' },
      { user_id: 'bob', role: 'member' },
    ])
    await migrate(db, { migrationsFolder: migrationFolder })
    assert.deepEqual((await client.query('SELECT id, slug, subdomain, tenant_id FROM shops ORDER BY id')).rows, shops)
    assert.equal((await client.query('SELECT count(*)::int AS count FROM tenant_members')).rows[0]!.count, 2)
    await assert.rejects(client.exec("UPDATE tenants SET status = 'deleted' WHERE id = 'default'"))
    await assert.rejects(client.exec("UPDATE tenant_members SET role = 'superadmin' WHERE user_id = 'alice'"))
    await assert.rejects(
      client.exec("INSERT INTO shops (id, name, slug, tenant_id) VALUES ('orphan', 'Orphan', 'orphan', 'unknown')"),
    )
    await assert.rejects(
      client.exec(
        "INSERT INTO shops (id, name, slug, subdomain) VALUES ('duplicate', 'Duplicate', 'duplicate', 'fashion')",
      ),
    )
    await assert.rejects(
      client.exec(
        "INSERT INTO platform_domains (id, root_domain, is_primary) VALUES ('pending', 'example.test', true)",
      ),
    )
    await client.exec(
      "INSERT INTO platform_domains (id, root_domain, status, is_primary) VALUES ('primary', 'example.test', 'verified', true)",
    )
    await assert.rejects(
      client.exec(
        "INSERT INTO platform_domains (id, root_domain, status, is_primary) VALUES ('second', 'other.test', 'verified', true)",
      ),
    )
  } finally {
    await client.close()
    await rm(migrationFolder, { recursive: true, force: true })
  }
})
