import { describe, it, expect, afterAll } from "vitest"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { dirname, join, relative, sep } from "path"
import { scan, scanSource } from "../src/scanner"
import type { ScanConfig } from "../src/types"

const lines = (...l: string[]) => l.join("\n")
const flagged = (src: string, config: Omit<ScanConfig, "files"> = {}) =>
  scanSource(src, "test.ts", config).filter(f => f.ruleId === "missing-auth-check").map(f => f.line)
const auth = (...src: string[]) => flagged(lines(...src))

describe("missing-auth-check router names and .route() chains", () => {
  it("checks routers by name", () => {
    expect(auth("userRouter.delete('/users', remove)")).toEqual([1])
    expect(auth("const api = express()", "api.delete('/users', remove)")).toEqual([2])
    expect(auth("const users: Router = express.Router()", "users.delete('/users', remove)")).toEqual([2])
    expect(auth("const v1 = new Router()", "v1.delete('/users', remove)")).toEqual([2])
  })
  it("ignores objects that are not routers", () => {
    expect(auth("cache.delete('/users', remove)", "client.get('/users', options)")).toEqual([])
  })
  it("honours .use(auth) on a renamed router", () => {
    expect(auth("userRouter.use(requireAuth)", "userRouter.delete('/users', remove)")).toEqual([])
  })
  it("flags each unprotected method in a chain", () => {
    expect(auth("router.route('/users')", "  .get(authenticate, list)", "  .delete(remove)")).toEqual([3])
    expect(auth("router.route('/users').delete(remove).get(authenticate, list)")).toEqual([1])
  })
  it("honours .all(auth) and public markers on a chain", () => {
    expect(auth("router.route('/users').all(authenticate).delete(remove)")).toEqual([])
    expect(auth("// public", "router.route('/health')", "  .get(health)")).toEqual([])
  })
})

describe("app.all()", () => {
  it("flags a handler with no auth", () => expect(auth("app.all('/x', remove)")).toEqual([1]))

  it.each([
    "app.all('/x', authenticate, remove)",
    "app.all('*', (req, res) => res.sendStatus(404))",
    "app.all('/(.*)', (req, res) => res.sendStatus(404))",
    "app.all('/api/*', (req, res, next) => next())",
    "app.all('/api/*', function (req, res, next) { next() })",
  ])("allows %s", src => expect(auth(src)).toEqual([]))
})

describe("Fastify, Hono and other routers", () => {
  it.each([
    ["const server = Fastify()", "server"],
    ["const server = fastify({ logger: true })", "server"],
    ["const web = new Hono()", "web"],
    ["const r = createRouter()", "r"],
    ["const r = new KoaRouter()", "r"],
  ])("checks routes on %s", (declaration, name) => {
    expect(auth(declaration, `${name}.get('/users', list)`)).toEqual([2])
  })

  it("does not treat hooks like useRouter() as routers", () => {
    expect(auth("const nav = useRouter()", "nav.get('/users', list)")).toEqual([])
  })

  it("honours Fastify auth hooks, but only for routes registered after them", () => {
    const fastify = "const fastify = Fastify()"
    expect(auth(fastify, "fastify.addHook('onRequest', authenticate)", "fastify.get('/x', list)")).toEqual([])
    expect(auth(fastify, "fastify.addHook('onResponse', authenticate)", "fastify.get('/x', list)")).toEqual([3])
    expect(auth(fastify, "fastify.get('/x', list)", "fastify.addHook('onRequest', authenticate)")).toEqual([2])
  })

  it("honours Fastify route options", () => {
    const fastify = "const fastify = Fastify()"
    expect(auth(fastify, "fastify.get('/x', { preHandler: auth }, async (request, reply) => {})")).toEqual([])
    expect(auth(fastify, "fastify.get('/x', { schema }, async (request, reply) => {})")).toEqual([2])
  })

  it("understands Hono wildcard prefixes", () => {
    const app = ["const app = new Hono()", "app.use('/api/*', authMiddleware)", "app.get('/api/users', (c) => c.json([]))", "app.get('/public', (c) => c.json([]))"]
    expect(auth(...app)).toEqual([4])
    expect(auth("const app = new Hono()", "app.use('*', authMiddleware)", "app.get('/x', (c) => c.json([]))")).toEqual([])
  })
})

describe("config.routers", () => {
  const src = "api.get('/users', list)"
  it("is how a custom name gets checked", () => {
    expect(flagged(src)).toEqual([])
    expect(flagged(src, { routers: ["api"] })).toEqual([1])
  })
  it("ignores names that are not plain identifiers", () => {
    expect(flagged(src, { routers: ["a-b", "(", ""] })).toEqual([])
  })
})

describe("notes for routes hallint cannot check", () => {
  const roots: string[] = []
  afterAll(() => roots.forEach(r => rmSync(r, { recursive: true, force: true })))

  async function notes(project: Record<string, string>, config: Omit<ScanConfig, "files"> = {}) {
    const root = mkdtempSync(join(tmpdir(), "hallint-notes-"))
    roots.push(root)
    for (const [name, source] of Object.entries(project)) {
      mkdirSync(dirname(join(root, name)), { recursive: true })
      writeFileSync(join(root, name), source)
    }
    const result = await scan({ ...config, files: root })
    return { notes: result.notes.map(n => `${relative(root, n.filePath).split(sep).join("/")}:${n.line} ${n.message}`), result }
  }

  it("reports NestJS decorators once per file", async () => {
    const { notes: found, result } = await notes({
      "users.ts": lines("@Controller('users')", "export class Users {", "  @Delete(':id')", "  remove() {}", "  @Get()", "  list() {}", "}"),
    })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatch(/^users\.ts:3 2 route decorator\(s\), such as @Delete\(\)/)
    expect(result.findings).toEqual([])
  })

  it("reports Next.js route handlers and API routes", async () => {
    const { notes: found } = await notes({
      "app/api/users/route.ts": "export async function DELETE(req: Request) { return Response.json({}) }",
      "pages/api/users.ts": "export default function handler(req, res) { res.json({}) }",
      "lib/route.ts": "export function helper() {}",
    })
    expect(found).toHaveLength(2)
    expect(found.some(n => /^app\/api\/users\/route\.ts:1 Next\.js route handler \(DELETE\)/.test(n))).toBe(true)
    expect(found.some(n => /^pages\/api\/users\.ts:1 Next\.js API route/.test(n))).toBe(true)
  })

  it("points at routers it does not know, and stops once they are listed", async () => {
    const project = { "routes.ts": "api.get('/users', async (req, res) => {})\napi.post('/users', async (req, res) => {})" }
    const { notes: found } = await notes(project)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('add "api" to routers in hallint.config.ts')
    expect((await notes(project, { routers: ["api"] })).notes).toEqual([])
  })

  it("reports routes whose path is a variable or array", async () => {
    const { notes: found } = await notes({
      "routes.ts": lines("app.get(USERS, (req, res) => {})", "app.get(['/a', '/b'], (req, res) => {})"),
    })
    expect(found).toHaveLength(2)
    expect(found[0]).toContain("not a plain string")
  })

  it("stays quiet about ordinary code", async () => {
    expect((await notes({
      "ok.ts": lines(
        "app.get('/users', authenticate, (req, res) => {})",
        "app.get('port')",
        "axios.get('/api/users')",
        "request(app).get('/users')",
        "cache.get('/key', callback)",
        "page.get('/x', (url) => url)",
      ),
    })).notes).toEqual([])
  })

  it("can be hidden with hallint-disable", async () => {
    expect((await notes({
      "routes.ts": lines("// hallint-disable-next-line missing-auth-check", "api.get('/users', (req, res) => {})"),
    })).notes).toEqual([])
  })
})
