import type { ExtractedProduct, PageKind, SourcePlatform } from '../../shared/types'
import type { PageBridgeSnapshot } from '../page-bridge'
import { detect1688PageKind, extract1688Detail, is1688Site, scan1688ListCards } from './alibaba1688'
import {
  detectAliExpressPageKind,
  extractAliExpressDetail,
  isAliExpressSite,
  scanAliExpressListCards,
} from './aliexpress'
import {
  detectGenericPageKind,
  extractGenericProduct,
  scanGenericListCards,
  type ScannedListCard,
} from './generic'
import {
  detectShopifyPageKind,
  extractShopifyDetail,
  isShopifySite,
  scanShopifyListCards,
} from './shopify'

export interface PageInspection {
  platform: SourcePlatform
  pageKind: PageKind
}

export function detectPlatform(url: URL, doc: Document, bridge?: PageBridgeSnapshot | null): SourcePlatform {
  if (is1688Site(url)) return '1688'
  if (isAliExpressSite(url)) return 'aliexpress'
  if (isShopifySite(url, doc, bridge)) return 'shopify'
  return 'generic'
}

export function inspectPage(url: URL, doc: Document, bridge?: PageBridgeSnapshot | null): PageInspection {
  const platform = detectPlatform(url, doc, bridge)
  let pageKind: PageKind
  switch (platform) {
    case '1688':
      pageKind = detect1688PageKind(url, doc)
      break
    case 'aliexpress':
      pageKind = detectAliExpressPageKind(url, doc)
      break
    case 'shopify':
      pageKind = detectShopifyPageKind(url, doc)
      break
    default:
      pageKind = detectGenericPageKind(url, doc)
  }
  return { platform, pageKind }
}

export async function extractProductFromPage(
  doc: Document,
  url: URL,
  bridge?: PageBridgeSnapshot | null,
): Promise<ExtractedProduct> {
  const platform = detectPlatform(url, doc, bridge)
  switch (platform) {
    case '1688':
      return extract1688Detail(doc, url, bridge)
    case 'aliexpress':
      return extractAliExpressDetail(doc, url, bridge)
    case 'shopify':
      return extractShopifyDetail(doc, url)
    default:
      return extractGenericProduct(doc, url, 'generic')
  }
}

export function scanListCardsFromPage(
  doc: Document,
  url: URL,
  bridge?: PageBridgeSnapshot | null,
): ScannedListCard[] {
  const platform = detectPlatform(url, doc, bridge)
  switch (platform) {
    case '1688':
      return scan1688ListCards(doc, url)
    case 'aliexpress':
      return scanAliExpressListCards(doc, url)
    case 'shopify':
      return scanShopifyListCards(doc, url)
    default:
      return scanGenericListCards(doc, url, 'generic')
  }
}
