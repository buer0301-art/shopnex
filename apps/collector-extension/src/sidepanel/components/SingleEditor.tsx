import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
} from 'lucide-react'
import { useState } from 'react'
import { sendRuntimeMessage } from '../../shared/messages'
import { applyPricingRule } from '../../shared/pricing'
import type {
  ExtensionShop,
  ExtractedProduct,
  PublishPreferences,
  PublishSingleResult,
  SourcePlatform,
} from '../../shared/types'

interface SingleEditorProps {
  selectedShop: ExtensionShop | null
  product: ExtractedProduct | null
  extracting: boolean
  extractError: string | null
  preferences: PublishPreferences
  onExtractCurrentTab: () => void
  onChangeProduct: (next: ExtractedProduct) => void
}

const PLATFORM_LABELS: Record<SourcePlatform, string> = {
  shopify: 'Shopify 独立站',
  '1688': '1688 货源网',
  aliexpress: 'AliExpress 速卖通',
  generic: '通用电商站',
}

export function SingleEditor({
  selectedShop,
  product,
  extracting,
  extractError,
  preferences,
  onExtractCurrentTab,
  onChangeProduct,
}: SingleEditorProps) {
  const [publishing, setPublishing] = useState(false)
  const [publishError, setPublishError] = useState<string | null>(null)
  const [publishResult, setPublishResult] = useState<PublishSingleResult | null>(null)
  const [showVariants, setShowVariants] = useState(false)

  const targetCurrency = selectedShop?.currency ?? 'USD'

  function toggleImage(index: number) {
    if (!product) return
    const nextImages = product.images.map((img, i) => (i === index ? { ...img, selected: !img.selected } : img))
    onChangeProduct({ ...product, images: nextImages })
  }

  function makePrimaryImage(index: number) {
    if (!product || index === 0) return
    const copy = [...product.images]
    const [picked] = copy.splice(index, 1)
    if (!picked) return
    picked.selected = true
    copy.unshift(picked)
    onChangeProduct({ ...product, images: copy })
  }

  async function handlePublish() {
    if (!product || !selectedShop) return
    setPublishing(true)
    setPublishError(null)
    setPublishResult(null)
    try {
      const res = await sendRuntimeMessage<PublishSingleResult>({
        type: 'PUBLISH_SINGLE',
        shopId: selectedShop.id,
        product,
        preferences,
      })
      if (!res.ok) {
        setPublishError(res.error)
        return
      }
      setPublishResult(res.data)
    } finally {
      setPublishing(false)
    }
  }

  const selectedImagesCount = product?.images.filter((i) => i.selected).length ?? 0
  const previewPrice = product ? applyPricingRule(product.price, preferences.pricing) : 0

  return (
    <div className="flex flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-slate-100 bg-white px-3.5 py-2">
        <div className="flex items-center gap-1.5">
          {product ? (
            <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
              {PLATFORM_LABELS[product.sourcePlatform]}
            </span>
          ) : (
            <span className="text-xs text-slate-500">当前标签页商品提取</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            setPublishResult(null)
            setPublishError(null)
            onExtractCurrentTab()
          }}
          disabled={extracting}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${extracting ? 'animate-spin' : ''}`} />
          <span>{product ? '重新采集本页' : '采集当前页'}</span>
        </button>
      </div>

      {extractError ? (
        <div className="m-3.5 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold">未能提取到商品详情</div>
            <div className="mt-0.5 text-[11px] text-amber-700">{extractError}</div>
          </div>
        </div>
      ) : null}

      {!product && !extracting ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
            <Sparkles className="h-5 w-5" />
          </div>
          <div className="text-sm font-semibold text-slate-800">打开任意商品详情页即可采集</div>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            支持 Shopify、1688、AliExpress 速卖通及全球主流独立站。点击上方“采集当前页”或网页右下角悬浮按钮自动填充。
          </p>
        </div>
      ) : null}

      {extracting && !product ? (
        <div className="flex flex-1 flex-col items-center justify-center py-14 text-xs text-slate-500">
          <Loader2 className="mb-2 h-6 w-6 animate-spin text-blue-600" />
          <span>正在解析页面商品结构与多规格 SKU...</span>
        </div>
      ) : null}

      {product ? (
        <div className="flex-1 space-y-3.5 overflow-y-auto p-3.5 pb-24">
          {publishResult ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-800">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>已成功发布至「{selectedShop?.name}」！</span>
              </div>
              {publishResult.totalImages > 0 ? (
                <div className="mt-1 text-[11px] text-emerald-700">
                  已自动转存 {publishResult.uploadedImages}/{publishResult.totalImages} 张高清图至店铺存储
                </div>
              ) : null}
              <div className="mt-2.5 flex flex-wrap gap-2">
                <a
                  href={publishResult.adminUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800"
                >
                  <span>在店铺后台查看</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                {publishResult.storefrontUrl && preferences.status === 'active' ? (
                  <a
                    href={publishResult.storefrontUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-300 hover:bg-emerald-100"
                  >
                    <span>前台网店预览</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          {publishError ? (
            <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{publishError}</span>
            </div>
          ) : null}

          {/* Title */}
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <label className="mb-1 block text-[11px] font-semibold text-slate-600">商品标题</label>
            <textarea
              rows={2}
              value={product.title}
              onChange={(e) => onChangeProduct({ ...product, title: e.target.value })}
              className="w-full resize-none rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-blue-500"
            />

            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">
                  源价格 ({product.currency || '原币种'})
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={product.price}
                  onChange={(e) => onChangeProduct({ ...product, price: Number.parseFloat(e.target.value) || 0 })}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <span className="mb-1 block text-[11px] text-slate-500">换算后店铺售价</span>
                <div className="flex h-[30px] items-center rounded-lg bg-blue-50 px-2.5 text-xs font-bold text-blue-700">
                  {targetCurrency} {previewPrice.toFixed(2)}
                </div>
              </div>
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">品牌 / 供应商</label>
                <input
                  type="text"
                  value={product.vendor ?? ''}
                  onChange={(e) => onChangeProduct({ ...product, vendor: e.target.value })}
                  placeholder="选填"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1 text-xs outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">商品标签（逗号分隔）</label>
                <input
                  type="text"
                  value={product.tags.join(', ')}
                  onChange={(e) =>
                    onChangeProduct({
                      ...product,
                      tags: e.target.value
                        .split(',')
                        .map((t) => t.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder="如 新品, 热销"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1 text-xs outline-none focus:border-blue-500"
                />
              </div>
            </div>
          </div>

          {/* Image Gallery Picker */}
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <ImageIcon className="h-3.5 w-3.5 text-blue-600" />
                <span>商品图片 ({selectedImagesCount}/20 张已选)</span>
              </div>
              <div className="flex gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() =>
                    onChangeProduct({
                      ...product,
                      images: product.images.map((img, idx) => ({ ...img, selected: idx < 20 })),
                    })
                  }
                  className="cursor-pointer text-blue-600 hover:underline"
                >
                  全选前20
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onChangeProduct({
                      ...product,
                      images: product.images.map((img, idx) => ({ ...img, selected: idx === 0 })),
                    })
                  }
                  className="cursor-pointer text-slate-500 hover:underline"
                >
                  仅留首图
                </button>
              </div>
            </div>

            {product.images.length === 0 ? (
              <div className="py-4 text-center text-xs text-slate-400">未提取到商品主图</div>
            ) : (
              <div className="grid grid-cols-4 gap-2">
                {product.images.map((img, idx) => (
                  <div
                    key={img.url}
                    className={`group relative aspect-square overflow-hidden rounded-lg border transition ${
                      img.selected ? 'border-blue-600 ring-2 ring-blue-500/20' : 'border-slate-200 opacity-50'
                    }`}
                  >
                    <img
                      src={img.url}
                      alt={img.alt ?? product.title}
                      onClick={() => toggleImage(idx)}
                      className="h-full w-full cursor-pointer object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => toggleImage(idx)}
                      className={`absolute top-1 right-1 flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-[10px] ${
                        img.selected ? 'bg-blue-600 text-white' : 'bg-slate-900/60 text-white'
                      }`}
                    >
                      {img.selected ? <Check className="h-2.5 w-2.5" /> : null}
                    </button>
                    {idx === 0 ? (
                      <span className="absolute bottom-0 left-0 bg-blue-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                        主图
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => makePrimaryImage(idx)}
                        className="absolute bottom-0 left-0 hidden cursor-pointer bg-slate-900/75 px-1.5 py-0.5 text-[9px] text-white group-hover:block"
                      >
                        设为主图
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Multi-variant summary */}
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <Layers className="h-3.5 w-3.5 text-indigo-600" />
                <span>
                  {product.variants.length > 0
                    ? `多规格 SKU（${product.options.map((o) => o.name).join(' / ')} · 共 ${String(product.variants.length)} 项）`
                    : '单品规格（无多维变体）'}
                </span>
              </div>
              {product.variants.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setShowVariants((v) => !v)}
                  className="cursor-pointer text-[11px] font-medium text-blue-600 hover:underline"
                >
                  {showVariants ? '收起明细' : '查看明细'}
                </button>
              ) : null}
            </div>

            {showVariants && product.variants.length > 0 ? (
              <div className="mt-2.5 max-h-48 overflow-y-auto rounded-lg border border-slate-100">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-2 py-1.5 font-medium">规格组合</th>
                      <th className="px-2 py-1.5 font-medium">目标售价</th>
                      <th className="px-2 py-1.5 font-medium">库存</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {product.variants.slice(0, 60).map((v, idx) => (
                      <tr key={v.sku ?? idx}>
                        <td className="px-2 py-1.5 text-slate-800">{Object.values(v.options).join(' / ')}</td>
                        <td className="px-2 py-1.5 font-semibold text-blue-700">
                          {targetCurrency} {applyPricingRule(v.price, preferences.pricing).toFixed(2)}
                        </td>
                        <td className="px-2 py-1.5 text-slate-500">{v.inventoryQuantity ?? '不限'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>

          {/* Sticky bottom publish CTA */}
          <div className="fixed right-0 bottom-0 left-0 border-t border-slate-200 bg-white/95 p-3 backdrop-blur-xs">
            <button
              type="button"
              disabled={publishing || !selectedShop}
              onClick={() => void handlePublish()}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-55"
            >
              {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              <span>
                {publishing
                  ? preferences.transferImages
                    ? '正在转存图片并发布商品...'
                    : '正在发布商品...'
                  : selectedShop
                    ? `发布到「${selectedShop.name}」(${preferences.status === 'draft' ? '存为草稿' : '直接上架'})`
                    : '请先选择目标店铺'}
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
