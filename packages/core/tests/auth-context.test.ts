import { describe, it, expect } from "vitest"
import { scanSource } from "../src/scanner"
import { allRules } from "../src/rules/index"

const lines = (...l: string[]) => l.join("\n")
const flagged = (src: string) =>
  scanSource(src, "test.ts", { rules: allRules })
    .filter(f => f.ruleId === "missing-auth-check")
    .map(f => f.line)

describe("missing-auth-check does not borrow from neighbouring routes", () => {
  it("auth on the previous route", () => {
    expect(flagged(lines(
      "router.get('/a', authenticate, (req, res) => {})",
      "router.post('/admin', (req, res) => {})",
    ))).toEqual([2])
  })

  it("auth on the next route", () => {
    expect(flagged(lines(
      "router.post('/admin', (req, res) => {})",
      "router.get('/a', authenticate, (req, res) => {})",
    ))).toEqual([1])
  })

  it("public marker above the previous route", () => {
    expect(flagged(lines(
      "// public",
      "app.get('/health', (q, r) => r.send(1))",
      "app.post('/admin', (q, r) => r.send(1))",
    ))).toEqual([3])
  })

  it("trailing public marker on the previous route", () => {
    expect(flagged(lines(
      "app.get('/health', (q, r) => r.send(1)) // public",
      "app.post('/admin', (q, r) => r.send(1))",
    ))).toEqual([2])
  })

  it("accepts a marker separated by comments and blank lines", () => {
    expect(flagged(lines(
      "// hallint-public",
      "// used by the load balancer",
      "",
      "app.get('/health', (q, r) => r.send(1))",
    ))).toEqual([])
  })

  it("accepts an auth check on the first line of the handler", () => {
    expect(flagged(lines(
      "router.get('/me', async (req, res) => {",
      "  const user = await auth(req)",
      "})",
    ))).toEqual([])
  })

  it("honours router.use(auth) anywhere above, on the same router only", () => {
    expect(flagged(lines(
      "router.use(authenticate)",
      "", "", "", "",
      "router.get('/x', (q, r) => r.send(1))",
      "app.get('/y', (q, r) => r.send(1))",
    ))).toEqual([7])
  })

  it("limits path-mounted auth to that path", () => {
    expect(flagged(lines(
      "app.use('/admin', requireAuth)",
      "app.get('/admin/users', (q, r) => r.send(1))",
      "app.get('/administrator', (q, r) => r.send(1))",
    ))).toEqual([3])
  })

  it("ignores a commented-out router.use(auth)", () => {
    expect(flagged(lines(
      "// router.use(authenticate)",
      "router.get('/x', (q, r) => r.send(1))",
    ))).toEqual([2])
  })

  it("does not count auth mentioned only in a path or a comment", () => {
    expect(flagged("router.post('/admin/auth', (req, res) => {}) // TODO auth")).toEqual([1])
  })
})
