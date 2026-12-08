import { describe, it, expect, afterAll } from "vitest"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { scan, scanSource } from "../src/scanner"

const lines = (...l: string[]) => l.join("\n")
const flagged = (ruleId: string, ...src: string[]) =>
  scanSource(lines(...src), "test.ts").filter(f => f.ruleId === ruleId).map(f => f.line)

describe("xss-innerHTML", () => {
  const xss = (...src: string[]) => flagged("xss-innerHTML", ...src)

  it.each([
    'el.innerHTML = "<b>safe</b>"',
    "el.innerHTML = '';",
    "el.innerHTML += `<hr>` // divider",
    "if (el.innerHTML === value) {}",
    "const clear = () => (el.innerHTML = '')",
  ])("allows %s", src => expect(xss(src)).toEqual([]))

  it.each([
    "el.innerHTML += userInput",
    'el.innerHTML = "<b>" + name + "</b>"',
    "el.innerHTML = `<b>${name}</b>`",
    "el.innerHTML = ''; el.innerHTML = name",
  ])("flags %s", src => expect(xss(src)).toEqual([1]))

  it("flags a literal continued on the next line", () => {
    expect(xss('el.innerHTML = "<ul>"', "  + items")).toEqual([1])
  })
})

describe("jwt-in-localstorage", () => {
  const jwt = (src: string) => flagged("jwt-in-localstorage", src)

  it.each(["localStorage.token = jwt", "localStorage['auth_token'] = jwt", "localStorage.setItem(TOKEN_KEY, jwt)"])(
    "flags %s", src => expect(jwt(src)).toEqual([1]))

  it.each(["localStorage.theme = 'dark'", "localStorage.setItem(AUTHOR_KEY, name)", "if (localStorage.token === a) {}"])(
    "allows %s", src => expect(jwt(src)).toEqual([]))
})

describe("missing-auth-check handler forms", () => {
  const auth = (...src: string[]) => flagged("missing-auth-check", ...src)

  it.each([
    "router.delete('/admin', deleteUsers)",
    "router.delete('/admin', users.remove)",
    "router.delete('/admin', asyncHandler(remove))",
    "router.delete('/admin', function (req, res) {})",
    "router.delete('/admin', rateLimit(5), async (req, res) => {})",
  ])("flags %s", src => expect(auth(src)).toEqual([1]))

  it.each([
    "router.delete('/admin', authenticate, deleteUsers)",
    "router.delete('/admin', passport.authenticate('jwt'), remove)",
    "router.delete('/admin', [requireRole('admin')], remove)",
    "app.get('port')",
  ])("allows %s", src => expect(auth(src)).toEqual([]))

  it("honours auth and public markers inside a multi-line route", () => {
    expect(auth("router.get(", "  '/me',", "  async (req, res) => {", "    await auth(req)", "  },", ")")).toEqual([])
    expect(auth("router.post(", "  '/hook',", "  /* hallint-public */ receive,", ")")).toEqual([])
  })

  it("reads a multi-line route and a multi-line router.use", () => {
    expect(auth("router.delete(", "  '/admin',", "  remove,", ")")).toEqual([1])
    expect(auth("router.use(", "  authenticate,", ")", "router.get('/x', list)")).toEqual([])
  })
})

describe("auth-masking", () => {
  const masked = (...src: string[]) => flagged("auth-masking", ...src)

  it.each([
    "const u = await verifyToken(t).catch(() => ({ admin: true }))",
    "verifyToken(t).then(use).catch(() => next())",
    "jwtVerify(t, k).catch((e) => { return { role: 'admin' } })",
  ])("flags %s", src => expect(masked(src)).toEqual([1]))

  it.each([
    "const u = await verifyToken(t).catch(() => null)",
    "verifyToken(t).catch(next)",
    "verifyToken(t).catch(e => next(e))",
    "verifyToken(t).catch(() => res.sendStatus(401))",
    "load(t).catch(() => ({ admin: true }))",
    "verifyToken(t).catch(() => ({ ok: false }))",
    "verifyToken(t).catch(e => ({ error: e.message }))",
    "authenticate(form).catch(e => { setMessage(e.message) })",
  ])("allows %s", src => expect(masked(src)).toEqual([]))

  it("flags a check that only logs and carries on", () => {
    expect(masked("try { await verifyToken(t) } catch (e) { console.error(e) }", "wipe()")).toEqual([1])
  })
  it("allows logging when the result is checked afterwards", () => {
    expect(masked(
      "try { user = await verifyToken(t) } catch (e) { console.error(e) }",
      "if (!user) return",
    )).toEqual([])
  })
})

describe("node_modules", () => {
  const root = mkdtempSync(join(tmpdir(), "hallint-"))
  mkdirSync(join(root, "node_modules", "dep"), { recursive: true })
  writeFileSync(join(root, "node_modules", "dep", "index.js"), "eval(x)")
  writeFileSync(join(root, "app.js"), "const a = 1")
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it("is skipped by default", async () => {
    expect((await scan({ files: root })).scannedFiles).toHaveLength(1)
  })
  it("is scanned when asked for directly", async () => {
    expect((await scan({ files: join(root, "node_modules") })).scannedFiles).toHaveLength(1)
  })
})
