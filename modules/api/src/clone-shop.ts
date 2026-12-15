import { sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'

// Called only inside createTenantShop's transaction after the source was locked and checked
// against the current tenant. Keep identifiers local and avoid loading a large catalogue into JS.
export async function cloneShop(
  tx: Conn,
  source: string,
  destination: string,
  options: { themes: boolean; fields: boolean; catalog: boolean },
) {
  if (options.themes) await tx.execute(sql`
    insert into shop_themes (shop_id, theme_id, name, marketplace_theme_id, role, draft, published, published_at, files, files_version)
    select ${destination}, theme_id, name, marketplace_theme_id, role, draft, published, published_at, files, files_version
    from shop_themes where shop_id = ${source}`)
  if (options.fields) await tx.execute(sql`
    insert into custom_field_definitions (shop_id, resource, key, label, type, options, storefront, position)
    select ${destination}, resource, key, label, type, options, storefront, position
    from custom_field_definitions where shop_id = ${source}`)
  if (!options.catalog) return

  // Regenerate every foreign key in a single statement/snapshot. No orders, app fulfillment
  // bindings, inventory or channel credentials are transferred. Prices need review before activation.
  await tx.execute(sql`
    with p as materialized (select *, gen_random_uuid() as new_id from products where shop_id = ${source}),
    c as materialized (select *, gen_random_uuid() as new_id from collections where shop_id = ${source}),
    v as materialized (
      select v.*, p.new_id as new_product, gen_random_uuid() as new_id
      from product_variants v join p on p.id = v.product_id where v.shop_id = ${source}
    ),
    o as materialized (
      select o.*, p.new_id as new_product, gen_random_uuid() as new_id
      from product_options o join p on p.id = o.product_id
    ),
    ov as materialized (
      select ov.*, o.new_id as new_option, gen_random_uuid() as new_id
      from product_option_values ov join o on o.id = ov.option_id
    ),
    new_products as (
      insert into products (id, shop_id, slug, title, status, description, description_html, vendor, product_type,
        is_gift_card, tags, seo_title, seo_description, custom_fields, price_cents)
      select new_id, ${destination}, slug, title, 'draft', description, description_html, vendor, product_type,
        is_gift_card, tags, seo_title, seo_description, case when ${options.fields} then custom_fields else '{}'::jsonb end,
        price_cents from p returning id
    ),
    new_collections as (
      insert into collections (id, shop_id, slug, title, description, description_html, image_url, seo_title, seo_description)
      select new_id, ${destination}, slug, title, description, description_html, image_url, seo_title, seo_description from c
      returning id
    ),
    new_variants as (
      insert into product_variants (id, shop_id, product_id, options_key, title, sku, price_cents,
        compare_at_price_cents, inventory_quantity, image_url, position)
      select new_id, ${destination}, new_product, options_key, title, sku, price_cents,
        compare_at_price_cents, case when inventory_quantity is null then null else 0 end, image_url, position from v
    ),
    new_images as (
      insert into product_images (product_id, url, alt, position)
      select p.new_id, i.url, i.alt, i.position from product_images i join p on i.product_id = p.id
    ),
    new_options as (
      insert into product_options (id, product_id, name, position)
      select new_id, new_product, name, position from o
    ),
    new_values as (
      insert into product_option_values (id, option_id, value, position)
      select new_id, new_option, value, position from ov
    ),
    new_selections as (
      insert into variant_option_values (variant_id, option_value_id)
      select v.new_id, ov.new_id from variant_option_values a
      join v on v.id = a.variant_id join ov on ov.id = a.option_value_id
    ),
    new_links as (
      insert into product_collections (product_id, collection_id, position)
      select p.new_id, c.new_id, pc.position from product_collections pc
      join p on p.id = pc.product_id join c on c.id = pc.collection_id
    )
    insert into resource_publications (shop_id, channel_id, resource_type, resource_id)
    select ${destination}, ch.id, resource.kind, resource.id
    from channels ch cross join (
      select 'product' as kind, id from new_products union all select 'collection', id from new_collections
    ) resource where ch.shop_id = ${destination} and ch.auto_publish`)
}
