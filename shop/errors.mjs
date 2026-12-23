export class ShopError extends Error {
  constructor(code, message = code, details = {}) {
    super(message)
    Object.assign(this, details)
    this.name = 'ShopError'
    this.code = code
  }
}
