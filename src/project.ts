// Project-wide pass for missing-auth-check: follows `app.use('/api', auth, usersRouter)`
// from the file that mounts a router to the file that defines it.
//
// A router file counts as protected only when we can prove it: every mount we can
// see for it has auth, and at least one exists. Anything we cannot resolve (aliases,
// dynamic requires, routers mounted from outside the scanned files) stays unprotected,
// so the rule keeps its finding instead of guessing.
import { dirname, resolve } from "path"
import type { ProjectContext } from "./types"
import { maskSource, callArgs } from "./rules/source"
import { AUTH_NAMES, ROUTER_DECLARATION, routeCalls, routerTargets, normalizePrefix } from "./rules/index"

const EXTENSIONS = ["ts", "tsx", "js", "jsx", "mjs", "cjs"]
// Mounts in tests (supertest and similar) rarely look like production wiring
const TEST_FILE = /(?:[.-](?:test|spec)\.[cm]?[jt]sx?$)|(?:[\\/]__tests__[\\/])/

interface Binding { file: string; name: string }   // name: "default", "*" or an export name

interface FileInfo {
  source: string
  masked: string
  vars: Set<string>
  bindings: Map<string, Binding>
}

interface Mount {
  file: string          // the file that calls .use()
  target: string        // the router or app it calls .use() on
  protectedHere: boolean
}

const IMPORT_FROM = /\bimport\s+(?!type\b)([^'"`;]+?)\s+from\s*["'`]([^"'`]+)["'`]/g
const REQUIRE_BINDING = /\b(?:const|let|var)\s+([\w$]+|\{[^}]*\})\s*=\s*require\s*\(\s*["'`]([^"'`]+)["'`]\s*\)(?:\s*\.\s*([\w$]+))?/g
const INLINE_REQUIRE = /^require\s*\(\s*["'`]([^"'`]+)["'`]\s*\)(?:\s*\.\s*([\w$]+))?$/

const covers = (prefix: string, path: string) => prefix === "" || path === prefix || path.startsWith(prefix + "/")

/** Resolve a relative import to one of the scanned files, trying the usual extensions. */
function resolveImport(from: string, spec: string, files: Map<string, string>): string | undefined {
  if (!spec.startsWith(".")) return undefined       // packages and path aliases are not followed
  const base = resolve(dirname(from), spec)
  const bare = base.replace(/\.[cm]?[jt]sx?$/, "")  // `./x.js` in ESM source means ./x.ts
  const candidates = [
    base,
    ...EXTENSIONS.map(e => `${base}.${e}`),
    ...EXTENSIONS.map(e => `${bare}.${e}`),
    ...EXTENSIONS.map(e => resolve(base, `index.${e}`)),
  ]
  // `files` is keyed by the normalised path, so / and \\ separators compare equal on Windows
  for (const candidate of candidates) {
    const hit = files.get(resolve(candidate))
    if (hit) return hit
  }
  return undefined
}

function parseBindings(file: string, source: string, masked: string, files: Map<string, string>): Map<string, Binding> {
  const bindings = new Map<string, Binding>()
  const add = (local: string, spec: string, name: string) => {
    const target = resolveImport(file, spec, files)
    if (target) bindings.set(local, { file: target, name })
  }
  const isCode = (index: number, word: string) => masked.startsWith(word, index)

  for (const m of source.matchAll(IMPORT_FROM)) {
    if (!isCode(m.index!, "import")) continue
    const [, clause, spec] = m
    const named = /\{([^}]*)\}/.exec(clause)
    const head = clause.replace(/\{[^}]*\}/, "").trim().replace(/,$/, "").trim()
    const ns = /^\*\s+as\s+([\w$]+)$/.exec(head)
    if (ns) add(ns[1], spec, "*")
    else if (/^[\w$]+$/.test(head)) add(head, spec, "default")
    for (const part of named?.[1].split(",") ?? []) {
      const item = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part)
      if (item && item[1] !== "type") add(item[2] ?? item[1], spec, item[1])
    }
  }

  for (const m of source.matchAll(REQUIRE_BINDING)) {
    if (!/^(?:const|let|var)/.test(masked.slice(m.index!, m.index! + 5))) continue
    const [, left, spec, prop] = m
    if (left.startsWith("{")) {
      for (const part of left.slice(1, -1).split(",")) {
        const item = /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*$/.exec(part)
        if (item) add(item[2] ?? item[1], spec, item[1])
      }
    } else add(left, spec, prop ?? "default")
  }
  return bindings
}

export function buildProject(sources: Map<string, string>, extraRouters: string[] = []): ProjectContext {
  const files = new Map([...sources.keys()].map(file => [resolve(file), file] as const))
  const info = new Map<string, FileInfo>()

  for (const [file, source] of sources) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue
    const masked = maskSource(source)
    const targets = routerTargets(masked, extraRouters)
    const vars = new Set<string>([
      ...[...masked.matchAll(ROUTER_DECLARATION)].map(m => m[1]),
      ...routeCalls(source, masked, targets).map(c => c.target),
      ...[...masked.matchAll(new RegExp(`(?<![\\w$])(${targets})\\s*\\.\\s*use\\s*\\(`, "g"))].map(m => m[1]),
    ])
    info.set(file, { source, masked, vars, bindings: parseBindings(file, source, masked, files) })
  }

  const mounts = new Map<string, Mount[]>()
  const key = (file: string, name: string) => `${file}\0${name}`
  const record = (file: string, name: string, mount: Mount) => {
    const list = mounts.get(key(file, name)) ?? []
    list.push(mount)
    mounts.set(key(file, name), list)
  }

  for (const [file, { source, masked, bindings }] of info) {
    if (TEST_FILE.test(file)) continue
    const targets = routerTargets(masked, extraRouters)
    const authMounts: { index: number; target: string; prefix: string }[] = []

    for (const use of masked.matchAll(new RegExp(`(?<![\\w$])(${targets})\\s*\\.\\s*use\\s*\\(`, "g"))) {
      const target = use[1]
      const args = callArgs(masked, use.index! + use[0].length - 1)
      if (!args.length) continue
      const first = /^\s*["'`]([^"'`]*)["'`]\s*$/.exec(source.slice(...args[0]))
      const prefix = normalizePrefix(first?.[1] ?? "")
      const rest = first ? args.slice(1) : args

      // Which arguments are routers defined in another scanned file?
      const routers = rest.map(range => {
        const text = source.slice(...range).trim()
        const inline = INLINE_REQUIRE.exec(text)
        if (inline) {
          const resolved = resolveImport(file, inline[1], files)
          return resolved ? { range, file: resolved, name: inline[2] ?? "default" } : undefined
        }
        const member = /^([\w$]+)(?:\s*\.\s*([\w$]+))?$/.exec(text)
        const bound = member && bindings.get(member[1])
        if (!member || !bound) return undefined
        if (member[2]) return bound.name === "*" ? { range, file: bound.file, name: member[2] } : undefined
        return { range, file: bound.file, name: bound.name }
      })

      const authBefore = (position: number) => rest.some((range, i) =>
        i < position && !routers[i] && AUTH_NAMES.test(masked.slice(...range)))

      if (!routers.some(Boolean)) {
        if (authBefore(rest.length)) authMounts.push({ index: use.index!, target, prefix })
        continue
      }

      routers.forEach((router, position) => {
        const mounted = router && info.get(router.file)
        if (!router || !mounted) return
        const protectedHere = authBefore(position) ||
          authMounts.some(a => a.target === target && covers(a.prefix, prefix))

        // One router var in the file, or the import names it. Otherwise we cannot tell
        // which router this is, so every candidate is treated as mounted without auth.
        const vars = [...mounted.vars]
        const named = mounted.vars.has(router.name) ? [router.name] : []
        const resolved = vars.length === 1 ? vars : named
        if (resolved.length) for (const name of resolved) record(router.file, name, { file, target, protectedHere })
        else for (const name of vars) record(router.file, name, { file, target, protectedHere: false })
      })
    }
  }

  const isProtected = (file: string, name: string, visiting: Set<string>): boolean => {
    const id = key(file, name)
    const list = mounts.get(id)
    if (!list?.length || visiting.has(id)) return false
    visiting.add(id)
    // A mount under a router that is itself mounted behind auth is covered too
    const ok = list.every(m => m.protectedHere || isProtected(m.file, m.target, visiting))
    visiting.delete(id)
    return ok
  }

  return { isProtected: (file, name) => isProtected(file, name, new Set()) }
}
