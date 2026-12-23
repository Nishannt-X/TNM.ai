import { ShopError } from './errors.mjs'

export function createCatalog(products) {
  const bySku = new Map()
  for (const product of products) {
    if (typeof product.sku !== 'string' || product.sku === '') {
      throw new ShopError('BAD_PRODUCT', 'sku must be a non-empty string')
    }
    if (bySku.has(product.sku)) throw new ShopError('DUPLICATE_SKU', `duplicate sku ${product.sku}`)
    if (!Number.isSafeInteger(product.price) || product.price < 0) {
      throw new ShopError('BAD_PRICE', `bad price for ${product.sku}`)
    }
    bySku.set(product.sku, { ...product })
  }

  return {
    get(sku) {
      const product = bySku.get(sku)
      if (!product) throw new ShopError('UNKNOWN_SKU', `unknown sku ${sku}`, { sku })
      return { ...product }
    },
    search({ text, category, maxPrice } = {}) {
      const needle = text === undefined ? '' : String(text).toLowerCase()
      return [...bySku.values()]
        .filter((p) => p.name.toLowerCase().includes(needle))
        .filter((p) => category === undefined || p.category === category)
        .filter((p) => maxPrice === undefined || p.price <= maxPrice)
        .sort((a, b) => a.price - b.price || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))
        .map((p) => ({ ...p }))
    }
  }
}
