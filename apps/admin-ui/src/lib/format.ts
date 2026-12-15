export function formatDate(date: Date | string, locale = 'en') {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(date))
}

// Order name as shown everywhere (Shopify style): #1001
export function orderName(orderNumber: number) {
  return `#${orderNumber}`
}

export function formatDateTime(date: Date | string, locale = 'en') {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date))
}
