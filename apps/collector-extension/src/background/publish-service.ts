import {
  addProductToCollection,
  createShopProduct,
  ensureSourceCustomFields,
} from '../api/shopnex'
import { buildCreateProductPayload } from '../shared/pricing'
import type {
  ExtensionAuthState,
  ExtractedProduct,
  PublishPreferences,
  PublishSingleResult,
} from '../shared/types'
import { transferProductImages } from './image-transfer'

export async function publishProductToShop(options: {
  auth: ExtensionAuthState
  shopId: string
  product: ExtractedProduct
  preferences: PublishPreferences
  onStage?: (stageText: string) => void
}): Promise<PublishSingleResult> {
  const { auth, shopId, product, preferences, onStage } = options
  const targetShop = auth.shops.find((s) => s.id === shopId)
  if (!targetShop) {
    throw new Error('未找到指定的目标店铺，请刷新店铺列表后重试')
  }

  let availableCustomFields = new Set<string>()
  if (preferences.saveSourceUrl) {
    onStage?.('检查店铺自定义字段...')
    availableCustomFields = await ensureSourceCustomFields(auth, shopId, targetShop.role)
  }

  let remap = new Map<string, string>()
  let uploadedCount = 0
  let totalImages = 0

  if (preferences.transferImages) {
    onStage?.('正在转存图片至店铺存储...')
    const transferred = await transferProductImages({
      auth,
      shopId,
      product,
      onProgress: (done, total) => {
        onStage?.(`转存图片 ${String(done)}/${String(total)}...`)
      },
    })
    remap = transferred.remap
    uploadedCount = transferred.uploadedCount
    totalImages = transferred.totalCount
  }

  onStage?.('正在创建店铺商品...')
  const payload = buildCreateProductPayload(product, {
    status: preferences.status,
    pricing: preferences.pricing,
    saveSourceUrl: preferences.saveSourceUrl,
    availableCustomFields,
    imageUrlRemap: remap,
  })

  const created = await createShopProduct(auth, shopId, payload)

  if (preferences.collectionId) {
    onStage?.('正在归入目标商品集合...')
    await addProductToCollection(auth, shopId, preferences.collectionId, created.id).catch(() => undefined)
  }

  const adminUrl = `${auth.instanceUrl}/admin/products/${created.id}`
  const storefrontUrl = targetShop.storefrontUrl
    ? `${targetShop.storefrontUrl.replace(/\/$/, '')}/products/${created.slug}`
    : null

  return {
    productId: created.id,
    slug: created.slug,
    title: created.title,
    uploadedImages: uploadedCount,
    totalImages,
    adminUrl,
    storefrontUrl,
  }
}
