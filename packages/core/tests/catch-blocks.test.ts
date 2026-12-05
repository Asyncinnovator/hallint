import { describe, it, expect } from "vitest"
import { scanSource } from "../src/scanner"
import { allRules } from "../src/rules/index"

const lines = (...l: string[]) => l.join("\n")
const flagged = (ruleId: string, src: string) =>
  scanSource(src, "test.ts", { rules: allRules })
    .filter(f => f.ruleId === ruleId)
    .map(f => f.line)

describe("swallowed-error catch forms", () => {
  const swallowed = (src: string) => flagged("swallowed-error", src)

  it("catch without a binding", () => {
    expect(swallowed(lines("try {", "  a()", "} catch {", "}"))).toEqual([3])
  })
  it("one-line empty catch followed by more code", () => {
    expect(swallowed(lines("try { a() } catch (e) {}", "foo()"))).toEqual([1])
  })
  it("brace on the line after catch", () => {
    expect(swallowed(lines("try { a() }", "catch (e)", "{", "}"))).toEqual([2])
  })
  it("empty promise .catch handlers", () => {
    expect(swallowed(lines(
      "a().catch(() => {})",
      "b().catch(e => {})",
      "c().catch(async (e: Error) => { /* ignore */ })",
      "d().catch(function () {})",
      "foo()",
    ))).toEqual([1, 2, 3, 4])
  })
  it("does not flag handlers that do something", () => {
    expect(swallowed(lines(
      "try { a() } catch { cleanup() }",
      "b().catch(handleError)",
      "c().catch(e => { log(e) })",
      "try { d() } catch (e) { return 'fallback' }",
    ))).toEqual([])
  })
  it("ignores catch inside strings, comments and regexes", () => {
    expect(swallowed(lines(
      "const a = 'catch (e) {}'",
      "// try { x() } catch {}",
      "/* catch {} */",
      "const re = /catch {}/",
      "const t = `catch {} ${'}'}`",
    ))).toEqual([])
  })
  it("is not confused by quotes or braces inside a regex", () => {
    expect(swallowed(lines("const q = s.replace(/['\"`{]/g, '')", "try { a() } catch {}"))).toEqual([2])
  })
})

describe("auth-masking fail-open forms", () => {
  const masked = (...catchPart: string[]) =>
    flagged("auth-masking", lines("try {", "  await verifyToken(t)", ...catchPart))

  it("catch without a binding", () => {
    expect(masked("} catch {", "  next()", "}")).toEqual([3])
  })
  it("logs and then calls next()", () => {
    expect(masked("} catch (e) {", "  console.error(e)", "  next()", "}")).toEqual([3])
  })
  it("returns true", () => {
    expect(masked("} catch {", "  return true", "}")).toEqual([3])
  })
  it("one-line try/catch", () => {
    expect(flagged("auth-masking", "try { jwt.verify(t, k) } catch (e) {}\nfoo()")).toEqual([1])
  })
  it("accepts forwarding the error to next(err)", () => {
    expect(masked("} catch (e) {", "  next(e)", "}")).toEqual([])
  })
  it("accepts return false", () => {
    expect(masked("} catch {", "  return false", "}")).toEqual([])
  })
  it("accepts a conditional pass-through that otherwise rejects", () => {
    expect(masked("} catch (e) {", "  if (optional) return next()", "  return res.sendStatus(401)", "}")).toEqual([])
  })
})
