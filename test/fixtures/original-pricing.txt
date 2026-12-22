// Shipping in dollars. Express orders never qualify for free shipping.
export default function price(input) {
  return input.express ? 12 + input.weight * 2
    : input.subtotal >= (input.member ? 35 : 50) ? 0 : 5 + input.weight
}
