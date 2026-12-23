import { ShopError } from './errors.mjs'

export function createCatalog(products) {
  if (!Array.isArray(products)) throw new ShopError('BAD_PRODUCTS', 'products must be an array')
  const bySku = new Map()
  for (const product of products) {
    if (typeof product !== 'object' || product === null || Array.isArray(product)) {
      throw new ShopError('BAD_PRODUCT', 'every product must be an object')
    }
    if (typeof product.sku !== 'string' || product.sku === '') {
      throw new ShopError('BAD_PRODUCT', 'sku must be a non-empty string')
    }
    if (bySku.has(product.sku)) throw new ShopError('DUPLICATE_SKU', `duplicate sku ${product.sku}`)
    if (!Number.isSafeInteger(product.price) || product.price < 0) {
      throw new ShopError('BAD_PRICE', `bad price for ${product.sku}`)
    }
    if (typeof product.name !== 'string') {
      throw new ShopError('BAD_PRODUCT', `name must be a string for ${product.sku}`)
    }
    bySku.set(product.sku, { ...product })
  }

  return {
    get(sku) {
      const product = typeof sku === 'string' ? bySku.get(sku) : undefined
      if (!product) {
        const label = typeof sku === 'string' ? sku : typeof sku
        throw new ShopError('UNKNOWN_SKU', `unknown sku ${label}`, { sku })
      }
      return { ...product }
    },
    search(query = {}) {
      if (typeof query !== 'object' || query === null || Array.isArray(query)) {
        throw new ShopError('BAD_QUERY', 'search argument must be an object')
      }
      const { text, category, maxPrice } = query
      if (text !== undefined && typeof text !== 'string') {
        throw new ShopError('BAD_QUERY', 'search text must be a string')
      }
      if (maxPrice !== undefined && (typeof maxPrice !== 'number' || Number.isNaN(maxPrice))) {
        throw new ShopError('BAD_QUERY', 'search maxPrice must be a number')
      }
      const needle = text === undefined ? '' : text.toLowerCase()
      return [...bySku.values()]
        .filter((p) => p.name.toLowerCase().includes(needle))
        .filter((p) => category === undefined || p.category === category)
        .filter((p) => maxPrice === undefined || p.price <= maxPrice)
        .sort((a, b) => a.price - b.price || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))
        .map((p) => ({ ...p }))
    }
  }
}
