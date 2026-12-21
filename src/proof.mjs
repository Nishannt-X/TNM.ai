import ts from 'typescript'

const K = ts.SyntaxKind
const binary = new Map([
  ['+', (a, b) => a + b], ['-', (a, b) => a - b], ['*', (a, b) => a * b],
  ['/', (a, b) => a / b], ['%', (a, b) => a % b], ['===', (a, b) => a === b],
  ['!==', (a, b) => a !== b], ['<', (a, b) => a < b], ['<=', (a, b) => a <= b],
  ['>', (a, b) => a > b], ['>=', (a, b) => a >= b]
])

function requireValid(condition, message = 'Unsupported pricing syntax') {
  if (!condition) throw new Error(message)
}

function domain(contract) {
  requireValid(contract && Object.getPrototypeOf(contract) === Object.prototype, 'Expected a contract object')
  const fields = Object.keys(contract)
  requireValid(fields.length && fields.length <= 16, 'Invalid contract field count')
  let size = 1
  for (const key of fields) {
    const values = contract[key]
    requireValid(/^[a-zA-Z_$][\w$]*$/.test(key) && !(key in Object.prototype) &&
      Array.isArray(values) && values.length, 'Invalid contract field: ' + key)
    size *= values.length
    requireValid(size <= 10000, 'Contract exceeds 10000 inputs')
    for (const value of values) {
      requireValid(typeof value === 'boolean' || Number.isFinite(value), 'Invalid domain value')
    }
    requireValid(new Set(values).size === values.length, 'Duplicate domain value')
  }
  return fields
}

// Translate both entire trees (even unreachable branches) to closures over primitives.
function compile(source, fields) {
  requireValid(typeof source === 'string' && source.length <= 8192, 'Invalid source size')
  const file = ts.createSourceFile('price.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const [fn] = file.statements
  if (file.statements.length !== 1 || !ts.isFunctionDeclaration(fn) || !fn.body) {
    throw new Error("Expected one pricing function")
  }
  requireValid(!Reflect.get(file, "parseDiagnostics").length &&
    /^export\s+default\s+function\s+price\s*\(\s*input\s*\)\s*$/.test(source.slice(fn.getStart(), fn.body.getStart())))
  let nested = false
  function expression(node, inside = false) {
    if (ts.isParenthesizedExpression(node)) return expression(node.expression, inside)
    if (ts.isNumericLiteral(node)) {
      requireValid(/^(0|[1-9]\d*)(\.\d+)?$/.test(node.getText()) && Number.isFinite(Number(node.text)))
      return () => Number(node.text)
    }
    if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return () => node.kind === K.TrueKeyword
    if (ts.isPropertyAccessExpression(node)) {
      const key = node.name.getText()
      requireValid(!node.questionDotToken && node.expression.getText() === 'input' && fields.includes(key))
      return input => input[key]
    }
    if (ts.isConditionalExpression(node)) {
      if (inside) nested = true
      const test = expression(node.condition, true)
      const yes = expression(node.whenTrue, true)
      const no = expression(node.whenFalse, true)
      return input => test(input) ? yes(input) : no(input)
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const arg = expression(node.operand, inside)
      if (node.operator === K.ExclamationToken) return input => !arg(input)
      if (node.operator === K.MinusToken) return input => -arg(input)
    }
    requireValid(ts.isBinaryExpression(node))
    const left = expression(node.left, inside)
    const right = expression(node.right, inside)
    const op = node.operatorToken.getText()
    if (op === '&&') return input => left(input) && right(input)
    if (op === '||') return input => left(input) || right(input)
    requireValid(binary.has(op))
    return input => binary.get(op)(left(input), right(input))
  }
  function statement(node) {
    if (ts.isBlock(node)) {
      const steps = node.statements.map(statement)
      return input => {
        for (const step of steps) {
          const value = step(input)
          if (value !== undefined) return value
        }
      }
    }
    if (ts.isIfStatement(node)) {
      const test = expression(node.expression)
      const yes = statement(node.thenStatement)
      const no = node.elseStatement && statement(node.elseStatement)
      return input => test(input) ? yes(input) : no?.(input)
    }
    requireValid(ts.isReturnStatement(node) && node.expression)
    return expression(node.expression)
  }
  const run = statement(fn.body)
  return { run, nested }
}

export function hasNestedTernary(source, contract) {
  return compile(source, domain(contract)).nested
}

export async function prove(beforeSource, afterSource, contract) {
  const fields = domain(contract)
  const original = compile(beforeSource, fields).run
  const candidate = compile(afterSource, fields).run
  const input = {}
  let checked = 0
  function visit(index) {
    if (index === fields.length) {
      const before = original(input)
      const after = candidate(input)
      requireValid(Number.isFinite(before) && Number.isFinite(after), 'Expected finite shipping costs')
      checked++
      return Object.is(before, after) ? null : { input: { ...input }, before, after }
    }
    const key = fields[index]
    for (const value of contract[key]) {
      input[key] = value
      const witness = visit(index + 1)
      if (witness) return witness
    }
    return null
  }
  const witness = visit(0)
  return { ok: !witness, checked, witness }
}

// Evaluate an individual basket with the same restricted interpreter as the audit.
export function quote(source, input) {
  const fields = domain(Object.fromEntries(Object.entries(input).map(([key, value]) => [key, [value]])))
  const price = compile(source, fields).run(input)
  requireValid(Number.isFinite(price), 'Invalid quote')
  return price
}
