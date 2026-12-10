# Changelog

All notable changes to hallint are documented here.
 
From v0.3.0, hallint is a single package, `@asyncinnovator/hallint`. It provides both the `hallint` command and the library, and every release has one version number. Each GitHub release tag (e.g. `v0.3.0`) matches that version.

Entries for v0.2.0 and earlier were published as two packages (`@asyncinnovator/hallint` core and `@asyncinnovator/hallint-cli`), and list both versions.

---

## [0.4.0] — 2026-12-10

`@asyncinnovator/hallint v0.4.0`

### New Features

- **Cross-file auth checking.** `missing-auth-check` follows routers across files. A router mounted behind auth in another file (`app.use('/api', authenticate, usersRouter)`) is no longer flagged, as long as every mount hallint can see has auth. It understands `import`, `require()`, relative paths, auth added earlier with `app.use(authenticate)`, and routers mounted inside other routers. Scan the whole source folder so mounts are visible. Mounts in test files are ignored. (#3)
- **`routers` option.** Lists extra router or app names in `hallint.config.ts`, for routers hallint cannot recognise, such as `routers: ['api', 'server']`.
- **"Not checked" list.** hallint now lists routes it cannot check yet instead of staying silent: NestJS `@Get()` decorators, Next.js route handlers, routes on unknown router names, and route paths held in a variable or array. The list is also returned as `result.notes`. It never changes the exit code, and `// hallint-disable-next-line missing-auth-check` hides a note.

### Improvements

- **missing-auth-check** now also checks `.route()` chains, routers named like `userRouter`, variables created with `express()`, `Router()`, `Fastify()` or `new Hono()`, and `app.all()` handlers. Catch-all `*` routes and middleware that takes `next` are skipped.
- Fastify `addHook('onRequest', authenticate)` counts as auth, and Hono-style `/api/*` paths are understood.

### Breaking Changes

None. **Some scans will report more issues**, because more route forms are now checked, so CI may fail on code that was clean before.

### Known Limitations

- Path aliases from `tsconfig.json`, such as `@/routes/users`, are not followed, so those routers are still flagged.
- Routers returned by factory functions, such as `createRouter(db)`, are not followed across files.
- Route paths held in a variable or array, NestJS decorators and Next.js route handlers are listed as not checked.

---

## [0.3.2] — 2026-12-08

`@asyncinnovator/hallint v0.3.2`

### Fixes

- **async-no-catch:** no longer part of the `recommended` rule set. Run `--rules all` to include it.
- **xss-innerHTML:** static strings are no longer flagged, and `innerHTML +=` now is.
- **jwt-in-localstorage:** now catches `localStorage.token = x`, `localStorage['token'] = x` and `setItem(TOKEN_KEY, x)`.
- **missing-auth-check:** now checks named handlers, `function` handlers, routes with call-style middleware, and multi-line route or `router.use(...)` calls. `authMiddleware`, `requireAdmin`, `isAdmin` and `requireRole` count as auth.
- **auth-masking:** now catches fail-open `.catch()` fallbacks, and a bare auth check whose error is only logged before the code carries on.
- **Scanning:** `node_modules` is skipped by default.

### Known Limitations

- Auth applied in another file is not seen, so those routes are still flagged.
- `.route()` chains, and routers named other than `app` or `router`, are not checked.

---

## [0.3.1] — 2026-12-06

`@asyncinnovator/hallint v0.3.1`

### Fixes

- **README on npm:** the 0.3.0 package was published with the old README, which still told people to install the deprecated `@asyncinnovator/hallint-cli`. The README in this release shows the single-package install instructions. There are no code changes since 0.3.0.

---

## [0.3.0] — 2026-12-06

`@asyncinnovator/hallint v0.3.0`

### Breaking Changes

- **One package instead of two.** The CLI is now part of `@asyncinnovator/hallint`, so installing it gives you both the `hallint` command and the library. Library imports are unchanged. `@asyncinnovator/hallint-cli` is deprecated and will not get new releases. If you installed it globally, run `npm uninstall -g @asyncinnovator/hallint-cli` first, then `npm install -g @asyncinnovator/hallint`.
- **Node.js 20 or newer is required.** Node 18 is no longer supported.
- **Some scans will report more issues.** The fixes below close gaps that let real problems pass, so CI may fail on code that was clean before. For example, a route at `/auth/login` no longer counts as protected just because its path contains `auth`.

### New Features

- **The CLI loads `hallint.config.{ts,mjs,js,cjs}`** from the current directory, so `publicRoutes` and other settings now apply on the command line. Flags override the file. Use `--no-config` to skip it. The config file is executed as code, so use `--no-config` when scanning untrusted code.
- **`--llm <openai|anthropic|ollama>` and `--llm-model <name>`** add plain-English explanations to findings (shown as `why:`). API keys are read from `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. The LLM layer is still opt-in, and it never changes the exit code.

### Fixes

- **missing-auth-check:** a route no longer borrows auth or `// public` markers from the route next to it. A marker now counts only on the route's own line or in the comments directly above it. `router.use(auth)` is honored anywhere above the route, limited to the same router and path prefix. Auth words in paths or comments are ignored.
- **swallowed-error:** now catches `catch {}` without a binding, one-line empty catches followed by more code, a brace on the next line, and empty `.catch()` handlers. Comments, strings and regexes no longer confuse it.
- **auth-masking:** now catches `catch {}` without a binding, logging and then calling `next()`, and `return true`. `next(err)` and `return false` count as rejecting.
- **LLM layer:** long token-like strings are masked in the flagged line before it is sent to a provider, and provider calls time out after 60 seconds.

### Security

- Updated dependencies. `npm audit` now reports 0 vulnerabilities, down from 21 (1 critical, 6 high). This includes `glob` 15 and ESLint 10.

### Internal

- Single-package layout (`src/`, `tests/`) and 65 tests.
- CI runs lint, typecheck, tests and build on Node 20, 22 and 24 for every pull request.
- Pushing a `vX.Y.Z` tag runs the same checks and publishes to npm through trusted publishing. The tag must match the `version` in `package.json`.

### Known Limitations

- Routes that use a named handler (`router.delete('/x', deleteUsers)`) are not checked by `missing-auth-check`.
- A multi-line `router.use(...)` is not recognized as mounted auth.
- A fallback such as `verifyToken(t).catch(() => ({ admin: true }))` is not flagged.

---

## [0.2.0] — 2025-07-21

`core v0.2.0 · cli v0.2.0`
 
### New Rules
 
- **`jwt-in-localstorage`** (high) — Detects JWT and auth tokens stored in `localStorage`. Tokens stored there are readable by any JavaScript on the page, making them vulnerable to XSS theft. Use `httpOnly` cookies instead.
- **`swallowed-error`** (high) — Detects empty or comment-only `catch` blocks that silently discard exceptions. A caught error that goes nowhere makes broken code look like working code and makes production debugging nearly impossible.
- **`auth-masking`** (critical) — Detects `catch` blocks that swallow errors thrown during authentication or token verification. If `verifyToken()` throws and the catch does nothing, the request proceeds as if auth succeeded — a direct security hole.
### New Features
 
- **`hallint-disable` inline suppression** — Suppress findings without removing code. Supports four forms:
  - `// hallint-disable` — suppress all rules on the current line
  - `// hallint-disable rule-id` — suppress a specific rule on the current line
  - `// hallint-disable-next-line [rule-id]` — suppress the following line
  - `// hallint-disable-block [rule-id]` / `// hallint-enable-block` — suppress a block of lines
  - Works with JS/TS (`//`) and Python (`#`) comment styles
  - Unclosed `hallint-disable-block` suppresses to end of file
- **`publicRoutes` config allowlist** — Declare intentionally public routes once in `ScanConfig` instead of adding inline comments to every route. Supports exact strings and regex patterns. Routes matching any entry are excluded from `missing-auth-check`.
```ts
  await scan({
    files: './src',
    publicRoutes: ['/health', '/login', /^\/api\/docs/],
  })
```
 
- **LLM layer opt-in** — Set `config.llm` to get plain-English explanations attached to every finding as `llmExplanation`. Supports OpenAI, Anthropic, and Ollama. Fully opt-in — works without any LLM config. LLM errors are silently ignored and never affect exit codes.
```ts
  await scan({
    files: './src',
    llm: { provider: 'anthropic', apiKey: process.env.ANTHROPIC_API_KEY },
  })
```
 
### Breaking Changes
 
None. All v0.1.x configs and rule sets continue to work without modification.


## [v0.1.6] — 2025-07-15
`core v0.1.7, v0.1.8 · cli v0.1.5, v0.1.6, v0.1.7`

### Fixes

- **missing-auth-check:** Context window expanded from 1 line to 3 lines above the route — `// public` and `// hallint-public` markers placed above a route are now reliably detected. Comment-only lines are stripped before the auth keyword check to prevent words like `auth` in comment prose from suppressing a real finding.
- **hallint --version:** Replaced hardcoded `"0.1.0"` with a dynamic read from `package.json`. Now prints both CLI and core versions:
  ```
  hallint-cli  v0.1.7
  hallint core v0.1.8
  ```
  Added `./package.json` to core `exports` to prevent `ERR_PACKAGE_PATH_NOT_EXPORTED` on Node 22.

### Documentation

- README rewritten with full CLI usage, real terminal output examples, inline suppression docs, public route marker docs, CI integration, and Windows installation troubleshooting.

---

## [v0.1.5] — 2025-07-13
`core v0.1.6 · cli v0.1.4`

### Fixes

- **hardcoded-secret:** Added prefix-based detection for well-known token formats — secrets passed directly to functions (e.g. `authenticate("ghp_...")`) are now caught without requiring an assignment separator. Covered prefixes: `ghp_`, `ghs_`, `github_pat_`, `sk-`, `xoxb-`, `xoxp-`, `xoxa-`, `AKIA`, `ya29.`, `AIza`. Comment lines and `process.env.` / `os.environ` reads are excluded.
- **async-no-catch:** Brace counter now strips inline string literals and template expressions before counting `{` / `}`, reducing false positives caused by braces inside quoted strings or `${...}` interpolations.
- **sql-injection:** Scoped finding message to accurately reflect actual detection coverage (direct concatenation and template literal interpolation only). No change to detection logic.

### Internal

- Scanner dispatch refactored: routing now checks for `rule.match()` presence rather than `rule.layer`. `layer` is now metadata only.

---

## [v0.1.4] — 2025-07-12
`core v0.1.4, v0.1.5 · cli v0.1.3, v0.1.4`

### Fixes

- **missing-auth-check:** Routes intentionally exposed without authentication can now be marked to suppress the rule. Supported markers:
  ```ts
  // public
  app.get('/health', (_req, res) => res.send('ok'))

  // hallint-public
  router.get('/status', (_req, res) => res.json({ status: 'up' }))

  router.post('/webhook', /* hallint-public */ async (req, res) => {
    res.sendStatus(204)
  })
  ```
  The marker can appear on the line above the route or inline on the same line.

---

## [v0.1.3] — 2025-07-08
`core v0.1.1, v0.1.2, v0.1.3 · cli v0.1.1, v0.1.2`

### Fixes

- **Directory scanning:** `hallint ./src` now correctly walks the directory and scans all `.js`, `.ts`, `.jsx`, `.tsx`, `.py` files. Previously, passing a bare directory path returned 0 findings because the glob received the folder path rather than its contents.
- **sql-injection — template literals:** User input interpolated via template literals (`` db.query(`SELECT ... ${req.params.id}`) ``) is now correctly detected. The regex used `\$` which the JS engine treated as an end-of-line anchor instead of a literal dollar sign.
- **xss-innerHTML — false positives:** Static string assignments (`el.innerHTML = "<b>safe</b>"`) are no longer flagged. Mixed Unicode/straight quotes in the negative lookahead broke the match logic entirely.

---

## [v0.1.2] — 2025-07-08
`core v0.1.0 · cli v0.1.0`

### Fixes

- Fixed CLI package not publishing correctly to npm. `@asyncinnovator/hallint-cli` is now available and installable.
- Fixed tsconfig paths alias for scoped package name.
- Updated lock file for scoped package name.

### Documentation

- Added README.md to `packages/core` and `packages/cli` — now displayed on individual npm package pages for `@asyncinnovator/hallint` and `@asyncinnovator/hallint-cli`.
- Fixed CLI command examples in docs.

---

## [v0.1.1] — 2025-07-07
`core v0.1.0 · cli v0.1.0`

### Fixes

- Fixed shebang line placement in CLI output.
- Added `files` field to CLI `package.json` to ensure correct files are included in the published package.
- Fixed scoped package name references across tsconfig.

---

## [v0.1.0] — 2025-07-07
`core v0.1.0 · cli v0.1.0`

Initial release of hallint.

### Packages

- `@asyncinnovator/hallint` — core library
- `@asyncinnovator/hallint-cli` — CLI wrapper

### Rules

| Rule | Severity | What it catches |
|---|---|---|
| `hardcoded-secret` | critical | API keys, tokens, passwords in source |
| `sql-injection` | critical | User input concatenated into query strings |
| `unsafe-eval` | critical | `eval()` or `new Function()` with dynamic input |
| `missing-auth-check` | high | Route handlers with no auth middleware |
| `xss-innerHTML` | high | Unsanitized strings assigned to `.innerHTML` |
| `permissive-cors` | high | `cors({ origin: '*' })` in route handlers |
| `async-no-catch` | medium | `async` functions with no error handling |
| `http-not-https` | medium | Hardcoded `http://` URLs in fetch/axios calls |

### Features

- `scan()` and `scanSource()` library API
- CLI with `--rules`, `--min-severity`, `--no-color`, `--help`, `--version` flags
- Regex and AST detection layers
- 16 tests across all 8 rules
- GitHub Actions CI on Node 20, 22, 24
- MIT license