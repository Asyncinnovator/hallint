import { describe, it, expect, afterAll } from "vitest"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { dirname, join, relative, sep } from "path"
import { scan, scanSource } from "../src/scanner"

const roots: string[] = []
afterAll(() => roots.forEach(r => rmSync(r, { recursive: true, force: true })))

/** Write a small project and return the files flagged by missing-auth-check. */
async function flaggedFiles(project: Record<string, string>): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "hallint-xfile-"))
  roots.push(root)
  for (const [name, source] of Object.entries(project)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), source)
  }
  const result = await scan({ files: root })
  return [...new Set(result.findings.filter(f => f.ruleId === "missing-auth-check")
    .map(f => relative(root, f.filePath).split(sep).join("/")))].sort()
}

const users = "const router = express.Router()\nrouter.get('/users', listUsers)\nexport default router\n"
const lines = (...l: string[]) => l.join("\n")

describe("missing-auth-check across files", () => {
  it("accepts a router mounted behind auth (the case from issue #3)", async () => {
    expect(await flaggedFiles({
      "app.ts": lines("import usersRouter from './routes/users'", "app.use('/api', authenticate, usersRouter)"),
      "routes/users.ts": users,
    })).toEqual([])
  })

  it("still flags a router mounted without auth", async () => {
    expect(await flaggedFiles({
      "app.ts": lines("import usersRouter from './routes/users'", "app.use('/api', usersRouter)"),
      "routes/users.ts": users,
    })).toEqual(["routes/users.ts"])
  })

  it("still flags a router nobody mounts, or that is imported from a package or alias", async () => {
    expect(await flaggedFiles({ "routes/users.ts": users })).toEqual(["routes/users.ts"])
    expect(await flaggedFiles({
      "app.ts": lines("import usersRouter from '@/routes/users'", "app.use('/api', authenticate, usersRouter)"),
      "routes/users.ts": users,
    })).toEqual(["routes/users.ts"])
  })

  it("flags the router when only one of two mounts has auth", async () => {
    expect(await flaggedFiles({
      "app.ts": lines(
        "import usersRouter from './routes/users'",
        "app.use('/api', authenticate, usersRouter)",
        "app.use('/open', usersRouter)",
      ),
      "routes/users.ts": users,
    })).toEqual(["routes/users.ts"])
  })

  it("accepts auth added earlier with app.use(auth), but not auth scoped to another path", async () => {
    const router = { "routes/users.ts": users }
    expect(await flaggedFiles({
      "app.ts": lines("import usersRouter from './routes/users'", "app.use(authenticate)", "app.use('/users', usersRouter)"),
      ...router,
    })).toEqual([])
    expect(await flaggedFiles({
      "app.ts": lines("import usersRouter from './routes/users'", "app.use('/admin', requireAuth)", "app.use('/users', usersRouter)"),
      ...router,
    })).toEqual(["routes/users.ts"])
    expect(await flaggedFiles({
      "app.ts": lines("import usersRouter from './routes/users'", "app.use('/users', usersRouter)", "app.use(authenticate)"),
      ...router,
    })).toEqual(["routes/users.ts"])
  })

  it("understands wildcard prefixes such as /api/*", async () => {
    expect(await flaggedFiles({
      "app.ts": lines("import u from './routes/users'", "app.use('/api/*', authMiddleware)", "app.use('/api/users', u)"),
      "routes/users.ts": users,
    })).toEqual([])
  })

  it("does not count auth placed after the router in the same call", async () => {
    expect(await flaggedFiles({
      "app.ts": lines("import usersRouter from './routes/users'", "app.use('/api', usersRouter, authenticate)"),
      "routes/users.ts": users,
    })).toEqual(["routes/users.ts"])
  })

  it("does not mistake a router named auth for the auth middleware", async () => {
    expect(await flaggedFiles({
      "app.ts": lines("import auth from './routes/auth'", "app.use('/auth', auth)"),
      "routes/auth.ts": "const router = express.Router()\nrouter.post('/login', login)\nexport default router\n",
    })).toEqual(["routes/auth.ts"])
  })

  it("understands require(), named imports, namespace imports and .js specifiers", async () => {
    const files = (mount: string[]) => ({
      "app.ts": lines(...mount),
      "routes/users.ts": "export const usersRouter = express.Router()\nusersRouter.get('/users', list)\n",
    })
    for (const mount of [
      ["import { usersRouter } from './routes/users'", "app.use('/api', authenticate, usersRouter)"],
      ["import { usersRouter as u } from './routes/users.js'", "app.use('/api', authenticate, u)"],
      ["import * as routes from './routes/users'", "app.use('/api', authenticate, routes.usersRouter)"],
      ["const { usersRouter } = require('./routes/users')", "app.use('/api', authenticate, usersRouter)"],
      ["app.use('/api', authenticate, require('./routes/users').usersRouter)"],
    ]) expect(await flaggedFiles(files(mount))).toEqual([])
  })

  it("follows routers mounted inside other routers", async () => {
    const project = (appMount: string) => ({
      "app.ts": lines("import api from './api'", appMount),
      "api/index.ts": lines(
        "import users from './users'",
        "const router = express.Router()",
        "router.use('/users', users)",
        "export default router",
      ),
      "api/users.ts": users,
    })
    expect(await flaggedFiles(project("app.use('/api', authenticate, api)"))).toEqual([])
    expect(await flaggedFiles(project("app.use('/api', api)"))).toEqual(["api/users.ts"])
  })

  it("accepts a router mounted behind auth with a path ending in a slash", async () => {
    expect(await flaggedFiles({
      "app.ts": lines("import u from './routes/users'", "app.use('/api/', authenticate, u)"),
      "routes/users.ts": users,
    })).toEqual([])
  })

  it("flags every router in a file when the mounted one cannot be told apart", async () => {
    const two = lines(
      "export const a = express.Router()",
      "export const b = express.Router()",
      "a.get('/a', one)",
      "b.get('/b', two)",
    )
    expect(await flaggedFiles({
      "app.ts": lines("import * as r from './routes'", "app.use('/api', authenticate, r.a)", "app.use('/open', r.b)"),
      "routes.ts": two,
    })).toEqual(["routes.ts"])
    expect(await flaggedFiles({
      "app.ts": lines("import { a, b } from './routes'", "app.use('/api', authenticate, a)", "app.use('/open', b)"),
      "routes.ts": two,
    })).toEqual(["routes.ts"])
  })

  it("ignores mounts in test files", async () => {
    expect(await flaggedFiles({
      "app.ts": lines("import u from './routes/users'", "app.use('/api', authenticate, u)"),
      "routes/users.ts": users,
      "routes/users.test.ts": lines("import u from './users'", "app.use(u)"),
    })).toEqual([])
  })

  it("leaves scanSource on its own, with no project to look at", () => {
    const found = scanSource(users, "users.ts").filter(f => f.ruleId === "missing-auth-check")
    expect(found).toHaveLength(1)
  })
})
