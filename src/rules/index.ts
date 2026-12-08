import type { Rule } from "../types"
import { maskSource, matchingBrace, callArgs, lineAt } from "./source"

// Pass 1: assignment-style secrets (api_key = "...", password: "...")
const SECRET_ASSIGNMENT = /(?:api[_-]?key|secret|token|password|passwd|pwd)\s*[=:]\s*["'`][A-Za-z0-9+/=_-]{16,}["'`]/i

// Pass 2: well-known secret prefixes used verbatim anywhere in the line.
// These are provider-issued formats with unambiguous prefixes, so no assignment
// context is needed — their presence in source is always a leak.
const SECRET_PREFIX = /["'`](?:ghp_|ghs_|github_pat_|sk-[A-Za-z0-9]{20,}|xoxb-|xoxp-|xoxa-|AKIA[0-9A-Z]{16}|ya29\.|AIza[0-9A-Za-z_-]{35})[A-Za-z0-9_-]*["'`]/

export const hardcodedSecret: Rule = {
  id: "hardcoded-secret",
  severity: "critical",
  languages: ["js", "ts", "jsx", "tsx", "py"],
  layer: "regex",
  message: "Hardcoded secret detected — API key, token, or password in source code",
  fix: "Move to environment variables: process.env.YOUR_SECRET_NAME",
  docs: "https://github.com/Asyncinnovator/hallint",
  match(source, _filePath) {
    const matches: { line: number; snippet?: string }[] = []
    const lines = source.split("\n")
    lines.forEach((line, i) => {
      // Skip comments and env-var reads — not leaks
      const trimmed = line.trim()
      if (/^\s*(?:\/\/|#)/.test(line)) return
      if (/process\.env\.|os\.environ/.test(line)) return
      if (SECRET_ASSIGNMENT.test(line) || SECRET_PREFIX.test(line))
        matches.push({ line: i + 1, snippet: trimmed })
    })
    return matches
  },
}

export const sqlInjection: Rule = {
  id: "sql-injection",
  severity: "critical",
  languages: ["js", "ts", "jsx", "tsx", "py"],
  layer: "regex",
  pattern: /(?:query|execute|exec|db\.run)\s*\(\s*["'`].*?[$]\{|["'`]\s*\+\s*(?:req\.|params\.|body\.|query\.)/,
  message: "Possible SQL injection — user input directly concatenated or interpolated into a query string",
  fix: 'Use parameterized queries: db.query("SELECT * FROM users WHERE id = ?", [userId])',
  docs: "https://github.com/Asyncinnovator/hallint",
}

export const unsafeEval: Rule = {
  id: "unsafe-eval",
  severity: "critical",
  languages: ["js", "ts", "jsx", "tsx"],
  layer: "regex",
  pattern: /\beval\s*\(|new\s+Function\s*\(/,
  message: "Unsafe eval() or new Function() — may execute attacker-controlled code",
  fix: "Avoid eval(). Use JSON.parse() for data, or a sandboxed interpreter.",
  docs: "https://github.com/Asyncinnovator/hallint",
}

const AUTH_NAMES = /\b(?:auth|authenticate|requireAuth|isAuthenticated|protect|verifyToken|ensureLoggedIn|authMiddleware|requireAdmin|isAdmin|requireRole)\b/
const PUBLIC_MARKER = /\/\/\s*(?:hallint-)?public\b|\/\*\s*(?:hallint-)?public\s*\*\//i

export const missingAuthCheck: Rule = {
  id: "missing-auth-check",
  severity: "high",
  languages: ["js", "ts"],
  layer: "ast",
  message: "Route handler may be missing authentication middleware",
  fix: "Add auth middleware: router.get('/route', authenticate, handler), or declare the path in publicRoutes config",
  docs: "https://github.com/Asyncinnovator/hallint",
  match(source, _filePath, config) {
    const matches: { line: number; snippet?: string }[] = []
    const lines = source.split("\n")
    const masked = maskSource(source)
    const code = masked.split("\n")
    // Auth mounted with app.use() / router.use(), optionally under a path prefix
    const mounted: { index: number; target: string; prefix: string }[] = []

    for (const m of masked.matchAll(/\b(app|router)\.use\s*\(/g)) {
      const args = callArgs(masked, m.index! + m[0].length - 1)
      if (!args.some(([from, to]) => AUTH_NAMES.test(masked.slice(from, to)))) continue
      const prefix = /^\s*["'`]([^"'`]*)["'`]/.exec(source.slice(...args[0]))?.[1] ?? ""
      mounted.push({ index: m.index!, target: m[1], prefix: prefix.replace(/\/$/, "") })
    }

    for (const route of masked.matchAll(/\b(app|router)\.(?:get|post|put|patch|delete)\s*\(/g)) {
      const args = callArgs(masked, route.index! + route[0].length - 1)
      if (args.length < 2) continue
      const routePath = /^\s*["'`]([^"'`]+)["'`]\s*$/.exec(source.slice(...args[0]))?.[1]
      if (!routePath) continue

      // The last argument is the handler: inline, or a reference such as controller.remove
      const handler = masked.slice(...args[args.length - 1]).trim()
      const inline = /^(?:async\b\s*)?(?:function\b|\(|[\w$]+\s*=>)/.test(handler)
      const named = /^[A-Za-z_$][\w$.]*(?:\([\s\S]*\))?$/.test(handler) && routePath.startsWith("/")
      if (!inline && !named) continue

      const target = route[1]
      const i = lineAt(masked, route.index!) - 1
      const line = lines[i]

      // Check config-level public routes allowlist
      if (config?.publicRoutes?.length) {
        const isAllowlisted = config.publicRoutes.some(entry =>
          typeof entry === "string" ? entry === routePath : entry.test(routePath)
        )
        if (isAllowlisted) continue
      }

      if (mounted.some(m => m.index < route.index! && m.target === target &&
        (m.prefix === "" || routePath === m.prefix || routePath.startsWith(m.prefix + "/")))) continue

      // Middleware arguments between the path and the handler
      if (args.slice(1, -1).some(([from, to]) => AUTH_NAMES.test(masked.slice(from, to)))) continue

      // Only this route's own code counts: its header, plus the first body line if a block opens
      const [handlerStart, handlerEnd] = args[args.length - 1]
      const first = handlerStart + source.slice(handlerStart, handlerEnd).search(/\S/)
      const last = lineAt(masked, handlerEnd) - 1
      let open = lineAt(masked, first) - 1
      while (open < last && !code[open].trimEnd().endsWith("{")) open++
      const ownCode = code.slice(i, code[open].trimEnd().endsWith("{") ? open + 2 : open + 1).join(" ")
      if (AUTH_NAMES.test(ownCode)) continue

      // Public markers: in the route header, or in the comments directly above it
      let isPublic = lines.slice(i, open + 1).some(l => PUBLIC_MARKER.test(l))
      for (let j = i - 1; !isPublic && j >= 0 && code[j].trim() === ""; j--)
        isPublic = PUBLIC_MARKER.test(lines[j])

      if (!isPublic) matches.push({ line: i + 1, snippet: line.trim() })
    }
    return matches
  },
}

// `=` or `+=`, not `==`
const INNER_HTML = /\.innerHTML\s*\+?=(?!=)/g
// The whole right-hand side is one literal with no ${} interpolation
const STATIC_VALUE = /^\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\$]|\\.|[$](?!\{))*`)\s*(?=$|[;,)}]|\/[/*])/

export const xssInnerHTML: Rule = {
  id: "xss-innerHTML",
  severity: "high",
  languages: ["js", "ts", "jsx", "tsx"],
  layer: "regex",
  message: "Unsanitized string assigned to innerHTML — potential XSS",
  fix: "Use textContent for plain text, or sanitize with DOMPurify first.",
  docs: "https://github.com/Asyncinnovator/hallint",
  match(source) {
    const lines = source.split("\n")
    return lines.flatMap((line, i) => {
      const unsafe = [...line.matchAll(INNER_HTML)].some(m => {
        const value = line.slice(m.index! + m[0].length)
        const literal = STATIC_VALUE.exec(value)
        if (!literal) return true
        // A literal that ends the line may still be continued with + on the next one
        return literal[0] === value && /^\s*[+.]/.test(lines[i + 1] ?? "")
      })
      return unsafe ? [{ line: i + 1, snippet: line.trim() }] : []
    })
  },
}

export const permissiveCors: Rule = {
  id: "permissive-cors",
  severity: "high",
  languages: ["js", "ts"],
  layer: "regex",
  pattern: /cors\s*\(\s*\{\s*origin\s*:\s*["'`]\*["'`]/,
  message: "CORS configured with wildcard origin (*) — allows any domain",
  fix: 'Restrict to specific domains: cors({ origin: "https://yourdomain.com" })',
  docs: "https://github.com/Asyncinnovator/hallint",
}

// Strip inline string literals from a line before counting braces, so that
// `{` / `}` inside quotes or template expressions don't throw off the depth counter.
// Handles single-line strings and template literals; multiline templates are left as-is
// (rare in practice). This is a heuristic — AST-based detection is planned for v0.2.
function stripStrings(line: string): string {
  return line
    .replace(/'[^'\\]*(?:\\.[^'\\]*)*'/g, "''")
    .replace(/"[^"\\]*(?:\\.[^"\\]*)*"/g, '""')
    .replace(/`[^`\\$]*(?:(?:\\.|\$(?!\{))[^`\\$]*)*`/g, "``")
    // Collapse ${...} expressions that weren't part of a full template (residual fragments)
    .replace(/\$\{[^}]*\}/g, "")
}

export const asyncNoCatch: Rule = {
  id: "async-no-catch",
  severity: "medium",
  languages: ["js", "ts", "jsx", "tsx"],
  layer: "ast",
  message: "async function has no error handling — unhandled rejections can crash the process",
  fix: "Wrap await calls in try/catch or add a .catch() handler.",
  docs: "https://github.com/Asyncinnovator/hallint",
  match(source, _filePath) {
    const matches: { line: number; snippet?: string }[] = []
    const lines = source.split("\n")
    const asyncFnPattern = /(?:^(?:export\s+)?(?:async\s+function|const\s+\w+\s*=\s*async\s*(?:\([^)]*\)|[^=]+)\s*=>)|async\s*(?:function\s*\w*\s*)?\([^)]*\)\s*=>|async\s*(?:function\s+\w+\s*)?\()/
    let insideAsync = false
    let braceDepth = 0
    let asyncStartLine = -1
    let bodyLines: string[] = []
    lines.forEach((line, i) => {
      if (asyncFnPattern.test(line.trim())) {
        insideAsync = true; braceDepth = 0; asyncStartLine = i + 1; bodyLines = []
      }
      if (insideAsync) {
        bodyLines.push(line)
        const stripped = stripStrings(line)
        braceDepth += (stripped.match(/\{/g) || []).length
        braceDepth -= (stripped.match(/\}/g) || []).length
        if (braceDepth <= 0 && bodyLines.length > 1) {
          const body = bodyLines.join("\n")
          if (/\bawait\b/.test(body) && !/\btry\b[\s\S]*\bcatch\b|\.catch\s*\(/.test(body))
            matches.push({ line: asyncStartLine, snippet: lines[asyncStartLine - 1].trim() })
          insideAsync = false
        }
      }
    })
    return matches
  },
}

export const httpNotHttps: Rule = {
  id: "http-not-https",
  severity: "medium",
  languages: ["js", "ts", "jsx", "tsx", "py"],
  layer: "regex",
  pattern: /(?:fetch|axios\.(?:get|post|put|delete|patch)|requests\.(?:get|post))\s*\(\s*["'`]http:\/\//,
  message: "Hardcoded http:// URL — data sent without encryption",
  fix: "Use https:// or move base URLs to environment config.",
  docs: "https://github.com/Asyncinnovator/hallint",
}

export const jwtInLocalStorage: Rule = {
  id: "jwt-in-localstorage",
  severity: "high",
  languages: ["js", "ts", "jsx", "tsx"],
  layer: "regex",
  // setItem with a literal or named key, localStorage.token = x, localStorage["token"] = x
  pattern: /localStorage\s*(?:\.\s*setItem\s*\(\s*(?:["'`][^"'`]*(?:token|jwt|auth|session|access)|[\w$.]*(?:token|jwt|auth(?!or)|session|access(?!ib))[\w$]*\s*,)|\.\s*[\w$]*(?:token|jwt|auth(?!or)|session|access(?!ib))[\w$]*\s*=(?!=)|\[\s*["'`][^"'`]*(?:token|jwt|auth(?!or)|session|access(?!ib))[^"'`]*["'`]\s*\]\s*=(?!=))/i,
  message: "JWT or auth token stored in localStorage — vulnerable to XSS token theft",
  fix: "Use httpOnly cookies instead: store tokens server-side and set them via Set-Cookie header with httpOnly and Secure flags.",
  docs: "https://github.com/Asyncinnovator/hallint",
}


// `catch {`, `catch (e) {` — but not the `.catch(` promise method
const CATCH_CLAUSE = /(?<![.\w$])catch\s*(?:\([^)]*\))?\s*\{/g
// `.catch(() => {`, `.catch(e => {`, `.catch(function () {`
const CATCH_HANDLER = /\.\s*catch\s*\(\s*(?:async\s*)?(?:function\b[^(]*\([^)]*\)|\([^)]*\)\s*(?::[^=]+)?=>|[\w$]+\s*=>)\s*\{/g

export const swallowedError: Rule = {
  id: "swallowed-error",
  severity: "high",
  languages: ["js", "ts", "jsx", "tsx"],
  layer: "ast",
  message: "Empty or near-empty catch block — exception is silently discarded",
  fix: "Log the error or rethrow it: catch (e) { logger.error(e); throw e }",
  docs: "https://github.com/Asyncinnovator/hallint",
  match(source) {
    const lines = source.split("\n")
    const code = maskSource(source)
    // Comments are blanked in `code`, so comment-only bodies count as empty
    return [...code.matchAll(CATCH_CLAUSE), ...code.matchAll(CATCH_HANDLER)]
      .filter(m => {
        const open = m.index! + m[0].length - 1
        return code.slice(open + 1, matchingBrace(code, open)).trim() === ""
      })
      .map(m => lineAt(code, m.index!))
      .sort((a, b) => a - b)
      .map(line => ({ line, snippet: lines[line - 1].trim() }))
  },
}

const AUTH_CALL = /\b(?:verifyToken|verify|authenticate|checkAuth|validateToken|jwtVerify|jwt\.verify|requireAuth|isAuthenticated|checkPermission)\s*\(/

const REJECTS = [
  /\bthrow\b|\breturn\s+false\b/,
  /(?:res|response)\s*\.\s*(?:status|sendStatus)\s*\(\s*(?:401|403|500)\s*\)/,
  /\bnext\s*\(\s*(?!(?:null|undefined)\b)(?=[^\s)"'`])/,  // next(err)
]
const rejectsRequest = (body: string) => REJECTS.some(r => r.test(body))
// Letting the request through is fail-open even if the error was logged
const FAILS_OPEN = /\bnext\s*\(\s*(?:null|undefined)?\s*\)|\breturn\s+true\b/
const LOG_CALL = /\b(?:console|logger)\.(?:error|warn)\s*\(/

// The try block is nothing but the check, and the catch does nothing but log
function logsAndContinues(tryBody: string, catchBody: string, after: string): boolean {
  const call = /^\s*(?:await\s+)?[\w$.]*\(/.exec(tryBody)
  if (!call || !AUTH_CALL.test(call[0])) return false
  const args = callArgs(tryBody, call[0].length - 1)
  const end = args.length ? args[args.length - 1][1] + 1 : call[0].length + 1
  const onlyCheck = /^\s*;?\s*$/.test(tryBody.slice(end))
  const onlyLogs = /^(?:\s*(?:console|logger)\.\w+\s*\([^()]*\)\s*;?)+\s*$/.test(catchBody)
  return onlyCheck && onlyLogs && !/^\s*(?:$|\}|finally\b)/.test(after)
}

// A fallback value that still says no, such as { ok: false } or { error }
const DENIAL = /\b(?:error|err)\b\s*[:,}]|\b(?:ok|success|valid|authenticated)\s*:\s*false\b/

// verifyToken(t).catch(() => ({ admin: true })) — indexes of the failing-open handlers
function openPromiseFallbacks(code: string): number[] {
  const found: number[] = []
  for (const m of code.matchAll(new RegExp(AUTH_CALL, "g"))) {
    let open = m.index! + m[0].length - 1
    // Walk the chain: auth(...).then(...).catch(...)
    for (;;) {
      let depth = 0
      let i = open
      for (; i < code.length; i++) {
        if (code[i] === "(") depth++
        else if (code[i] === ")" && --depth === 0) break
      }
      const next = /^\s*\.\s*(then|catch|finally)\s*\(/.exec(code.slice(i + 1))
      if (!next) break
      open = i + next[0].length
      if (next[1] !== "catch") continue

      const args = callArgs(code, open)
      if (!args.length) break
      const handler = code.slice(...args[0]).trim()
      const arrow = /^(?:async\s*)?(?:\([^)]*\)(?:\s*:[^=]+)?|[\w$]+)\s*=>\s*([\s\S]*)$/.exec(handler)
      const body = arrow ? arrow[1] : /^(?:async\s*)?function\b[^{]*(\{[\s\S]*)$/.exec(handler)?.[1]
      if (body === undefined || rejectsRequest(body) || DENIAL.test(body)) break
      const failsOpen = body.startsWith("{")
        ? FAILS_OPEN.test(body) || /\breturn\s+\{/.test(body) || /^\{\s*\}$/.test(body)
        : /^(?:\(\s*\{|true\b|next\s*\(\s*(?:null|undefined)?\s*\))/.test(body)
      if (failsOpen) found.push(i + 1 + next[0].indexOf("catch"))
      break
    }
  }
  return found
}

export const authMasking: Rule = {
  id: "auth-masking",
  severity: "critical",
  languages: ["js", "ts", "jsx", "tsx"],
  layer: "ast",
  message: "Catch block swallows an auth/token error — failed authentication may silently pass",
  fix: "Rethrow or respond with 401 in the catch block: catch (e) { return res.status(401).json({ error: 'Unauthorized' }) }",
  docs: "https://github.com/Asyncinnovator/hallint",
  match(source) {
    const matches: { line: number; snippet?: string }[] = []
    const lines = source.split("\n")
    const code = maskSource(source)
    for (const tryMatch of code.matchAll(/\btry\s*\{/g)) {
      const tryOpen = tryMatch.index! + tryMatch[0].length - 1
      const tryClose = matchingBrace(code, tryOpen)
      const tryBody = code.slice(tryOpen + 1, tryClose)
      if (!AUTH_CALL.test(tryBody)) continue

      const clause = /^\s*catch\s*(?:\([^)]*\))?\s*\{/.exec(code.slice(tryClose + 1))
      if (!clause) continue
      const catchOpen = tryClose + clause[0].length
      const catchClose = matchingBrace(code, catchOpen)
      const body = code.slice(catchOpen + 1, catchClose)

      const failsOpen = FAILS_OPEN.test(body) || !LOG_CALL.test(body) ||
        logsAndContinues(tryBody, body, code.slice(catchClose + 1))

      if (!rejectsRequest(body) && failsOpen) {
        const line = lineAt(code, code.indexOf("catch", tryClose))
        matches.push({ line, snippet: lines[line - 1].trim() })
      }
    }
    for (const index of openPromiseFallbacks(code)) {
      const line = lineAt(code, index)
      matches.push({ line, snippet: lines[line - 1].trim() })
    }
    return matches
  },
}

export const allRules: Rule[] = [
  hardcodedSecret, sqlInjection, unsafeEval, missingAuthCheck,
  xssInnerHTML, permissiveCors, asyncNoCatch, httpNotHttps,
  jwtInLocalStorage, swallowedError, authMasking,
]

// async-no-catch is noisy on valid code, so it only runs with --rules all
export const recommendedRules: Rule[] = allRules.filter(r => r !== asyncNoCatch)
