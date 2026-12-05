import type { Rule } from "../types"
import { maskSource, matchingBrace, lineAt } from "./source"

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

const AUTH_NAMES = /\b(?:auth|authenticate|requireAuth|isAuthenticated|protect|verifyToken|ensureLoggedIn)\b/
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
    const code = maskSource(source).split("\n")
    const routePattern = /(app|router)\.(get|post|put|patch|delete)\s*\(\s*["'`]([^"'`]+)["'`]\s*(?:,\s*\w+)*\s*,\s*(?:async\s*)?\([^)]*\)\s*=>/
    // Auth mounted with app.use() / router.use(), optionally under a path prefix
    const mounted: { target: string; prefix: string }[] = []

    lines.forEach((line, i) => {
      const useMatch = /\b(app|router)\.use\s*\(\s*(?:["'`]([^"'`]*)["'`])?/.exec(line)
      if (useMatch && /\.use\s*\(/.test(code[i]) && AUTH_NAMES.test(code[i]))
        mounted.push({ target: useMatch[1], prefix: (useMatch[2] ?? "").replace(/\/$/, "") })

      const routeMatch = routePattern.exec(line)
      if (!routeMatch || !/(?:app|router)\./.test(code[i])) return

      const [, target, , routePath] = routeMatch

      // Check config-level public routes allowlist
      if (config?.publicRoutes?.length) {
        const isAllowlisted = config.publicRoutes.some(entry =>
          typeof entry === "string" ? entry === routePath : entry.test(routePath)
        )
        if (isAllowlisted) return
      }

      if (mounted.some(m => m.target === target &&
        (m.prefix === "" || routePath === m.prefix || routePath.startsWith(m.prefix + "/")))) return

      // Only this route's own code counts: its line, plus the first body line if a block opens
      const ownCode = code[i].trimEnd().endsWith("{") ? `${code[i]} ${code[i + 1] ?? ""}` : code[i]
      if (AUTH_NAMES.test(ownCode)) return

      // Public markers: on the route line, or in the comments directly above it
      let isPublic = PUBLIC_MARKER.test(line)
      for (let j = i - 1; !isPublic && j >= 0 && code[j].trim() === ""; j--)
        isPublic = PUBLIC_MARKER.test(lines[j])

      if (!isPublic) matches.push({ line: i + 1, snippet: line.trim() })
    })
    return matches
  },
}

export const xssInnerHTML: Rule = {
  id: "xss-innerHTML",
  severity: "high",
  languages: ["js", "ts", "jsx", "tsx"],
  layer: "regex",
  pattern: /\.innerHTML\s*=\s*(?!["'`])/,
  message: "Unsanitized string assigned to innerHTML — potential XSS",
  fix: "Use textContent for plain text, or sanitize with DOMPurify first.",
  docs: "https://github.com/Asyncinnovator/hallint",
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
  pattern: /localStorage\s*\.\s*setItem\s*\(\s*["'`][^"'`]*(?:token|jwt|auth|session|access)[^"'`]*["'`]/i,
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
    const authCall = /\b(?:verifyToken|verify|authenticate|checkAuth|validateToken|jwtVerify|jwt\.verify|requireAuth|isAuthenticated|checkPermission)\s*\(/

    for (const tryMatch of code.matchAll(/\btry\s*\{/g)) {
      const tryOpen = tryMatch.index! + tryMatch[0].length - 1
      const tryClose = matchingBrace(code, tryOpen)
      if (!authCall.test(code.slice(tryOpen + 1, tryClose))) continue

      const clause = /^\s*catch\s*(?:\([^)]*\))?\s*\{/.exec(code.slice(tryClose + 1))
      if (!clause) continue
      const catchOpen = tryClose + clause[0].length
      const body = code.slice(catchOpen + 1, matchingBrace(code, catchOpen))

      const rejects =
        /\bthrow\b|\breturn\s+false\b/.test(body) ||
        /(?:res|response)\s*\.\s*(?:status|sendStatus)\s*\(\s*(?:401|403|500)\s*\)/.test(body) ||
        /\bnext\s*\(\s*(?!(?:null|undefined)\b)(?=[^\s)"'`])/.test(body)  // next(err)
      // Letting the request through is fail-open even if the error was logged
      const failsOpen = /\bnext\s*\(\s*(?:null|undefined)?\s*\)|\breturn\s+true\b/.test(body)
      const logs = /\b(?:console|logger)\.(?:error|warn)\s*\(/.test(body)

      if (!rejects && (failsOpen || !logs)) {
        const line = lineAt(code, code.indexOf("catch", tryClose))
        matches.push({ line, snippet: lines[line - 1].trim() })
      }
    }
    return matches
  },
}

export const allRules: Rule[] = [
  hardcodedSecret, sqlInjection, unsafeEval, missingAuthCheck,
  xssInnerHTML, permissiveCors, asyncNoCatch, httpNotHttps,
  jwtInLocalStorage, swallowedError, authMasking,
]

export const recommendedRules: Rule[] = allRules
