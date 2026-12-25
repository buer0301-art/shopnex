import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import type { PublishPreferences } from '../../shared/types'

interface PricingBarProps {
  preferences: PublishPreferences
  targetCurrency: string
  sourceCurrency?: string
  onChange: (next: PublishPreferences) => void
}

export function PricingBar({ preferences, targetCurrency, sourceCurrency, onChange }: PricingBarProps) {
  const [expanded, setExpanded] = useState(false)

  function updatePricing(patch: Partial<PublishPreferences['pricing']>) {
    onChange({
      ...preferences,
      pricing: { ...preferences.pricing, ...patch },
    })
  }

  return (
    <div className="border-b border-slate-200 bg-slate-50/80 px-3.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="font-medium text-slate-600">发布状态:</span>
          <button
            type="button"
            onClick={() => onChange({ ...preferences, status: 'draft' })}
            className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
              preferences.status === 'draft'
                ? 'bg-slate-800 text-white'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
            }`}
          >
            草稿箱
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...preferences, status: 'active' })}
            className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
              preferences.status === 'active'
                ? 'bg-emerald-600 text-white'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
            }`}
          >
            直接上架
          </button>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-100"
        >
          <SlidersHorizontal className="h-3 w-3 text-blue-600" />
          <span>
            ×{preferences.pricing.multiplier}
            {preferences.pricing.fixedAddition ? ` +${preferences.pricing.fixedAddition}` : ''}
          </span>
          {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
      </div>

      {expanded ? (
        <div className="mt-2.5 space-y-2.5 rounded-xl border border-slate-200 bg-white p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-700">
              价格换算公式 ({sourceCurrency || '源币种'} → {targetCurrency})
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => updatePricing({ multiplier: 1, fixedAddition: 0 })}
                className="cursor-pointer rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-200"
              >
                1:1 原价
              </button>
              <button
                type="button"
                onClick={() => updatePricing({ multiplier: 0.35, fixedAddition: 0 })}
                title="人民币约 ×0.14 换美元并 ×2.5 倍加价"
                className="cursor-pointer rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700 hover:bg-blue-100"
              >
                CNY→USD (×0.35)
              </button>
              <button
                type="button"
                onClick={() => updatePricing({ multiplier: 2, fixedAddition: 0 })}
                className="cursor-pointer rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-200"
              >
                ×2 倍
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-[11px] text-slate-500">乘以倍率 / 汇率</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={preferences.pricing.multiplier}
                onChange={(e) => updatePricing({ multiplier: Number.parseFloat(e.target.value) || 0 })}
                className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] text-slate-500">固定加价 ({targetCurrency})</span>
              <input
                type="number"
                step="0.1"
                value={preferences.pricing.fixedAddition}
                onChange={(e) => updatePricing({ fixedAddition: Number.parseFloat(e.target.value) || 0 })}
                className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
              />
            </label>
          </div>

          <div className="space-y-1.5 border-t border-slate-100 pt-2">
            <label className="flex cursor-pointer items-center justify-between">
              <span className="text-[11px] text-slate-700">尾数自动对齐 .99 定价</span>
              <input
                type="checkbox"
                checked={preferences.pricing.roundTo99}
                onChange={(e) => updatePricing({ roundTo99: e.target.checked })}
                className="accent-blue-600"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between">
              <span className="text-[11px] text-slate-700">自动转存图片至店铺存储（防盗链）</span>
              <input
                type="checkbox"
                checked={preferences.transferImages}
                onChange={(e) => onChange({ ...preferences, transferImages: e.target.checked })}
                className="accent-blue-600"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between">
              <span className="text-[11px] text-slate-700">自动保存货源采购链接（后台私有字段）</span>
              <input
                type="checkbox"
                checked={preferences.saveSourceUrl}
                onChange={(e) => onChange({ ...preferences, saveSourceUrl: e.target.checked })}
                className="accent-blue-600"
              />
            </label>
          </div>
        </div>
      ) : null}
    </div>
  )
}
