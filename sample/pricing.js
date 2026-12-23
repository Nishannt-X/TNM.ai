export default function price(input) {
  if (input.express) {
    return 12 + input.weight * 2
  }
  if (input.subtotal >= (input.member ? 35 : 50)) {
    return 0
  }
  return 5 + input.weight
}
