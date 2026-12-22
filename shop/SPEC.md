# Corner Shop backend: specification

A sample app for the TNM.ai night crew. Plain Node 24 ES modules, no dependencies, no I/O. State lives in objects passed in or created by `create*` functions. This file is the contract: when code and spec disagree, the code is wrong.

## General rules
- Money is always an integer number of cents. Rounding is half up, applied once at the end of a calculation.
- Invalid input throws `ShopError` (exported from `shop/errors.mjs`) with a `code`. Functions never mutate their arguments unless this spec says so.
- Time is passed in as epoch milliseconds (`now`). Nothing reads the clock.

## money.mjs
- `percentOf(cents, percent)`: percent from 0 to 100, decimals allowed. Bad input: `BAD_AMOUNT`.
- `allocate(cents, weights)`: splits cents in proportion to the weights. The parts always add up exactly to `cents`. Leftover cents go to the largest remainders, earliest index first on ties. All-zero or empty weights: `BAD_WEIGHTS`.
- `format(cents)`: `$1,234.05`, and `-$0.50` for negatives.

## catalog.mjs
- `createCatalog(products)`: product is `{ sku, name, price, category, taxable }`. Duplicate sku: `DUPLICATE_SKU`. Negative or non-integer price: `BAD_PRICE`.
- `.get(sku)`: a copy, or throws `UNKNOWN_SKU`. `.search({ text, category, maxPrice })`: case-insensitive name match, inclusive max price, sorted by price and then sku.

## inventory.mjs
- `createInventory({ sku: count })`. `.available(sku, now)` is stock minus active reservations.
- `.reserve(id, items, now, ttlMs = 900000)`: all or nothing. If any line is short, nothing is reserved and it throws `OUT_OF_STOCK` with `sku`. Repeated skus in `items` are added together. Reusing an active id: `DUPLICATE_RESERVATION`.
- A reservation is active while `now < expiresAt`. At `expiresAt` it is gone.
- `.commit(id, now)`: removes the stock for good. Expired or unknown: `RESERVATION_GONE`. `.release(id)`: safe to call twice. `.restock(sku, count)`.

## cart.mjs
- `createCart()` returns `{ lines: [] }`. `addItem(cart, sku, qty)`, `setQty(cart, sku, qty)`, `removeItem(cart, sku)` each return a new cart. Adding an existing sku merges the quantity. Quantity is an integer from 1 to 99 per line, otherwise `BAD_QTY`. `setQty` to 0 removes the line.
- `subtotal(cart, catalog)`.

## coupons.mjs
- Coupon: `{ code, type: 'percent' | 'fixed' | 'bogo', value, sku?, category?, minSubtotal?, startsAt?, endsAt?, maxUses? }`. Codes are case-insensitive.
- Valid when `startsAt <= now < endsAt` (missing bounds are open), the cart subtotal is at least `minSubtotal`, and `uses < maxUses`.
- `applyCoupons(cart, catalog, coupons, { now, uses })` returns `{ discount, applied, rejected: [{ code, reason }] }`. Reasons: `NOT_STARTED`, `EXPIRED`, `MIN_SUBTOTAL`, `USED_UP`, `NO_MATCH`, `DUPLICATE`.
- `percent` and `fixed` apply only to matching lines when `sku` or `category` is set. `bogo`: every second unit of `sku` is free.
- Order: bogo, then percent, then fixed. Each works on what is left after the previous ones. The total discount never exceeds the subtotal, and a line never goes below zero.

## tax.mjs
- `taxFor(lines, rate)`: lines are `{ amount, taxable }` after discounts. Sum the taxable amounts, then round once.

## shipping.mjs
- `quoteShipping({ subtotal, weightGrams, express, member })`, where subtotal is after discounts. Standard costs 500 plus 100 per started kg above the first. Standard is free from 5000, or from 3500 for members. Express is double the standard price before free shipping, and is never free. Zero or negative weight: `BAD_WEIGHT`.

## orders.mjs
- `checkout({ id, cart, catalog, inventory, coupons, now, uses, taxRate, shipping })` reserves stock and returns an order `{ id, status: 'pending', lines, subtotal, discount, tax, shipping, total, createdAt }`. Empty cart: `EMPTY_CART`. The discount is spread over the lines with `allocate`. If anything fails after reserving, the reservation is released.
- `transition(order, event, now)` returns a new order: pending -pay-> paid -ship-> shipped -deliver-> delivered. pending or paid -cancel-> cancelled. Anything else: `BAD_TRANSITION`. Each change is added to `history` as `{ from, to, at }`.

## refunds.mjs
- `refund(order, items, now)`: only paid, shipped or delivered orders, otherwise `NOT_REFUNDABLE`. Refunds each unit at what was really paid for it, after discount and including tax. Shipping is refunded only when every unit has been refunded. Never refunds more units than were bought (`BAD_QTY`), and all refunds together never exceed `total`. Returns `{ order, amount }`.

## reports.mjs
- `salesReport(orders, { from, to })`: orders created with `from <= createdAt < to`, ignoring pending and cancelled. Returns `{ orders, gross, refunds, net, averageOrder, topSkus }`. `topSkus` has at most 5 `{ sku, units }`, by units and then sku. An empty period returns zeros, never NaN.
- `toCsv(orders)`: header `id,status,total,createdAt`, ISO dates. Fields containing a comma, quote or newline are quoted, with quotes doubled.
