// Routes hallint cannot check yet. They are reported as notes, so that "no issues"
// never silently means "some of your routes were not looked at".
import { maskSource, callArgs, lineAt } from "./rules/source"
import { routerTargets } from "./rules/index"

export interface UncheckedRoute { line: number; message: string }

const METHODS = "get|post|put|patch|delete|all"
// (req, res) => …, async (request, reply) => …, ctx => …, (c) => …, function (req, res) {…}
const REQUEST_HANDLER = /^(?:async\s*)?(?:function\b[^(]*)?(?:\(\s*|(?=[\w$]+\s*=>))_?(?:req|request|ctx|context|c|event)\b/

export function uncheckedRoutes(filePath: string, source: string, extraRouters: string[] = []): UncheckedRoute[] {
  const masked = maskSource(source)
  const notes: UncheckedRoute[] = []
  const known = new RegExp(`^(?:${routerTargets(masked, extraRouters)})$`)

  // NestJS-style decorators
  const decorators = [...masked.matchAll(/@(Get|Post|Put|Patch|Delete|All)\s*\(/g)]
  if (decorators.length) notes.push({
    line: lineAt(masked, decorators[0].index!),
    message: `${decorators.length} route decorator(s), such as @${decorators[0][1]}() — guards and auth are not checked`,
  })

  // Next.js route handlers and pages/api routes
  if (/(?:^|[\\/])route\.[cm]?[jt]sx?$/.test(filePath)) {
    const handler = /\bexport\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/.exec(masked)
    if (handler) notes.push({
      line: lineAt(masked, handler.index),
      message: `Next.js route handler (${handler[1]}) — auth is not checked`,
    })
  }
  const nextApi = /[\\/]pages[\\/]api[\\/]/.test(filePath) ? /\bexport\s+default\b/.exec(masked) : null
  if (nextApi) notes.push({ line: lineAt(masked, nextApi.index), message: "Next.js API route — auth is not checked" })

  // Route-shaped calls on a name hallint does not know, or with a path it cannot read
  const seen = new Set<string>()
  for (const m of masked.matchAll(new RegExp(`(?<![\\w$.])([A-Za-z_$][\\w$]*)\\s*\\.\\s*(${METHODS})\\s*\\(`, "g"))) {
    const [text, receiver, method] = m
    const args = callArgs(masked, m.index! + text.length - 1)
    if (args.length < 2) continue
    if (!REQUEST_HANDLER.test(masked.slice(...args[args.length - 1]).trim())) continue

    const first = source.slice(...args[0]).trim()
    const line = lineAt(masked, m.index!)
    if (known.test(receiver)) {
      if (!/^["'`]/.test(first))
        notes.push({ line, message: `${receiver}.${method}() has a path that is not a plain string (a variable or array), so it was skipped` })
    } else if (/^["'`]\//.test(first) && !seen.has(receiver)) {
      seen.add(receiver)
      notes.push({
        line,
        message: `${receiver}.${method}(${first}, …) looks like a route, but "${receiver}" is not a router hallint knows — add "${receiver}" to routers in hallint.config.ts`,
      })
    }
  }
  return notes.sort((a, b) => a.line - b.line)
}
