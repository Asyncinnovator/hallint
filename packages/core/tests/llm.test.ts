import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest"
import { mkdtempSync, writeFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { scan } from "../src/scanner"

const SECRET = "sk-abc123abc123abc123abc"
let dir: string
let file: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "hallint-llm-"))
  file = join(dir, "a.ts")
  writeFileSync(file, `const apiKey = "${SECRET}"\n`)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))
afterEach(() => vi.unstubAllGlobals())

const run = () => scan({ files: file, llm: { provider: "anthropic", apiKey: "test" } })
const ok = () => vi.fn(async (_url: string, _init: RequestInit) =>
  new Response(JSON.stringify({ content: [{ text: " because " }] })))

describe("LLM layer", () => {
  it("attaches the explanation", async () => {
    vi.stubGlobal("fetch", ok())
    expect((await run()).findings[0].llmExplanation).toBe("because")
  })

  it("never sends the secret to the provider", async () => {
    const fetchMock = ok()
    vi.stubGlobal("fetch", fetchMock)
    const result = await run()
    expect(String(fetchMock.mock.calls[0][1].body)).not.toContain(SECRET)
    expect(result.findings[0].snippet).toContain(SECRET) // local output is unchanged
  })

  it("sets a request timeout", async () => {
    const fetchMock = ok()
    vi.stubGlobal("fetch", fetchMock)
    await run()
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  })

  it("keeps findings and summary when the provider fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline") }))
    const result = await run()
    expect(result.summary.critical).toBe(1)
    expect(result.findings[0].llmExplanation).toBeUndefined()
  })
})
