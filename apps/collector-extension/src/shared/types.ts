export type SourcePlatform = 'shopify' | '1688' | 'aliexpress' | 'generic'
export type PageKind = 'detail' | 'list' | 'unknown'
export type ShopRole = 'owner' | 'admin' | 'member'
export type ProductPublishStatus = 'draft' | 'active'

export interface ExtensionUser {
  id: string
  name: string
  email: string
  image: string | null
}

export interface ExtensionShop {
  id: string
  name: string
  slug: string
  subdomain: string
  currency: string
  language: string
  status: 'active' | 'paused'
  storefrontUrl: string | null
  tenantId: string
  tenantName: string
  role: ShopRole
}

export interface ShopCollection {
  id: string
  title: string
  slug: string
  productCount: number
}

export interface ExtensionAuthState {
  instanceUrl: string
  token: string
  expiresAt: string
  user: ExtensionUser
  shops: ExtensionShop[]
  selectedShopId: string | null
}

export interface PricingRule {
  /** Multiplier applied to source price (e.g. 0.14 * 2.5 = 0.35 for CNY -> USD with markup) */
  multiplier: number
  /** Fixed amount added after multiplier in target shop currency */
  fixedAddition: number
  /** Round final price to .99 psychological ending when enabled */
  roundTo99: boolean
}

export interface PublishPreferences {
  status: ProductPublishStatus
  transferImages: boolean
  saveSourceUrl: boolean
  collectionId: string | null
  pricing: PricingRule
}

export interface ExtractedImage {
  url: string
  alt?: string
  selected: boolean
}

export interface ExtractedOption {
  name: string
  values: string[]
}

export interface ExtractedVariant {
  sku?: string
  price: number
  compareAtPrice?: number
  inventoryQuantity?: number
  imageUrl?: string
  options: Record<string, string>
}

export interface ExtractedProduct {
  sourceUrl: string
  sourcePlatform: SourcePlatform
  title: string
  descriptionHtml: string
  vendor?: string
  productType?: string
  currency?: string
  price: number
  compareAtPrice?: number
  images: ExtractedImage[]
  options: ExtractedOption[]
  variants: ExtractedVariant[]
  tags: string[]
}

export interface ExtractedListItem {
  id: string
  url: string
  title: string
  imageUrl: string | null
  priceText: string
  price: number | null
  currency?: string
  sourcePlatform: SourcePlatform
}

export interface PageContextSnapshot {
  url: string
  platform: SourcePlatform
  pageKind: PageKind
  listModeEnabled: boolean
  listItems: ExtractedListItem[]
  selectedUrls: string[]
}

export type BatchItemStatus =
  | 'queued'
  | 'extracting'
  | 'uploading_images'
  | 'publishing'
  | 'succeeded'
  | 'failed'
  | 'paused_verification'

export interface BatchJobItem {
  url: string
  title: string
  imageUrl: string | null
  fallbackPrice: number | null
  sourcePlatform: SourcePlatform
  status: BatchItemStatus
  progressText: string
  productId?: string
  productSlug?: string
  adminUrl?: string
  storefrontUrl?: string | null
  error?: string
}

export interface BatchQueueState {
  running: boolean
  pausedReason: string | null
  targetShopId: string | null
  targetShopName: string | null
  items: BatchJobItem[]
}

export interface PublishSingleResult {
  productId: string
  slug: string
  title: string
  uploadedImages: number
  totalImages: number
  adminUrl: string
  storefrontUrl: string | null
}
