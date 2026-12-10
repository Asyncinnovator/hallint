#!/usr/bin/env node
import { createRequire } from 'module'
import { existsSync } from 'fs'
import { resolve } from 'path'
import { createJiti } from 'jiti'
import { scan } from './index'
import type { ScanConfig, Finding, Severity, LLMConfig, ScanNote } from './index'

const require = createRequire(__filename)
const args = process.argv.slice(2)

if (args.includes("--help") || args.includes("-h") || args.length === 0) {
  console.log(`
  hallint — detect security and quality issues in AI-generated code

  Usage:
    hallint [files]                    Scan files (glob patterns supported)
    hallint ./src                      Scan a directory
    hallint ./src --rules all
    hallint ./src --min-severity high

  Options:
    --rules <set>        Rule set: recommended (default) | all
    --min-severity       Minimum: critical | high | medium | low | info
    --no-color           Disable colored output
    --llm <provider>     Explain findings: openai | anthropic | ollama
                         (sends flagged lines to that provider)
    --llm-model <name>   Model to use with the provider
    --no-config          Do not load hallint.config.{ts,mjs,js,cjs}
    --help, -h           Show this help
    --version, -v        Show version
  `)
  process.exit(0)
}

if (args.includes("--version") || args.includes("-v")) {
  const { version } = require("../package.json") as { version: string }
  console.log(`hallint v${version}`)
  process.exit(0)
}
const noColor = args.includes("--no-color")
const VALUE_FLAGS = ["--rules", "--min-severity", "--llm", "--llm-model"]
const PROVIDERS = ["openai", "anthropic", "ollama"]
const KEY_VARS: Record<string, string> = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY" }
const opts: Record<string, string> = {}
const files: string[] = []
for (let i = 0; i < args.length; i++) {
  if (VALUE_FLAGS.includes(args[i])) opts[args[i]] = args[++i] ?? ""
  else if (!args[i].startsWith("-")) files.push(args[i])
}

if (!files.length) { console.error("Error: no files specified."); process.exit(1) }
if (opts["--llm"] !== undefined && !PROVIDERS.includes(opts["--llm"])) {
  console.error(`Error: --llm must be one of: ${PROVIDERS.join(", ")}`); process.exit(2)
}

type FileConfig = Partial<Omit<ScanConfig, "files">>

// Loads the config from the current directory. This executes the file.
async function loadConfig(): Promise<FileConfig> {
  if (args.includes("--no-config")) return {}
  const path = ["ts", "mjs", "js", "cjs"].map(ext => resolve(`hallint.config.${ext}`)).find(p => existsSync(p))
  if (!path) return {}
  const config = await createJiti(__filename).import(path, { default: true })
  if (!config || typeof config !== "object") throw new Error(`${path} must export a config object`)
  return config as FileConfig
}

// API keys come from the environment unless the config file sets one
function buildLLMConfig(file: FileConfig): LLMConfig | undefined {
  const provider = (opts["--llm"] ?? file.llm?.provider) as LLMConfig["provider"] | undefined
  if (!provider) return undefined
  const base = file.llm?.provider === provider ? file.llm : undefined
  const keyVar = KEY_VARS[provider]
  const apiKey = base?.apiKey ?? (keyVar ? process.env[keyVar] : undefined)
  if (keyVar && !apiKey) {
    console.error(`Warning: ${keyVar} is not set — continuing without explanations.`)
    return undefined
  }
  return { ...base, provider, apiKey, model: opts["--llm-model"] ?? base?.model }
}

// Flags win over the config file
function buildConfig(file: FileConfig): ScanConfig {
  const flagRules = opts["--rules"] === undefined ? undefined : opts["--rules"] === "all" ? "all" : "recommended"
  return {
    ...file,
    files,
    rules: flagRules ?? file.rules ?? "recommended",
    minSeverity: (opts["--min-severity"] as Severity | undefined) ?? file.minSeverity ?? "info",
    llm: buildLLMConfig(file),
  }
}

const c = {
  reset: noColor ? "" : "\x1b[0m", bold: noColor ? "" : "\x1b[1m", dim: noColor ? "" : "\x1b[2m",
  red: noColor ? "" : "\x1b[31m", yellow: noColor ? "" : "\x1b[33m", blue: noColor ? "" : "\x1b[34m",
  cyan: noColor ? "" : "\x1b[36m", green: noColor ? "" : "\x1b[32m",
}

const SEV_COLOR: Record<Severity, string> = {
  critical: c.red, high: c.red, medium: c.yellow, low: c.blue, info: c.dim,
}
function sevColor(s: Severity): string { return SEV_COLOR[s] }

function fmt(f: Finding): string {
  const loc = `${f.filePath}:${f.line}`
  const sev = `${sevColor(f.severity)}${f.severity.toUpperCase()}${c.reset}`
  const lines = [`  ${c.bold}${loc}${c.reset} ${sev} ${c.dim}[${f.ruleId}]${c.reset}`, `  ${f.message}`]
  if (f.snippet) lines.push(`  ${c.dim}> ${f.snippet}${c.reset}`)
  if (f.fix)     lines.push(`  ${c.cyan}fix: ${f.fix}${c.reset}`)
  if (f.llmExplanation) lines.push(`  why: ${f.llmExplanation}`)
  return lines.join("\n")
}

// Routes hallint does not understand yet. Never changes the exit code.
function printNotes(notes: ScanNote[]) {
  if (!notes.length) return
  console.log(`${c.bold}Not checked:${c.reset} hallint found routes it does not understand yet, so it cannot say if they are protected:`)
  for (const n of notes.slice(0, 10)) console.log(`  ${n.filePath}:${n.line} ${c.dim}${n.message}${c.reset}`)
  if (notes.length > 10) console.log(`  ${c.dim}...and ${notes.length - 10} more${c.reset}`)
  console.log()
}

async function main() {
  console.log(`\n${c.bold}hallint${c.reset} scanning ${files.join(", ")}...\n`)
  try {
    const config = buildConfig(await loadConfig())
    const result = await scan(config)
    if (config.llm && result.findings.length && !result.findings.some(f => f.llmExplanation))
      console.error("Warning: no explanations returned — check the API key, model and connection.")
    if (!result.findings.length) {
      console.log(`${c.green}✓ No issues found${c.reset} in ${result.scannedFiles.length} file(s) (${result.durationMs}ms)\n`)
      printNotes(result.notes)
      process.exit(0)
    }
    const byFile = new Map<string, Finding[]>()
    for (const f of result.findings) { if (!byFile.has(f.filePath)) byFile.set(f.filePath, []); byFile.get(f.filePath)!.push(f) }
    for (const [file, findings] of byFile) { console.log(`${c.bold}${file}${c.reset}`); for (const f of findings) { console.log(fmt(f)); console.log() } }
    const { critical, high, medium, low, info } = result.summary
    const total = result.findings.length
    console.log(`${c.bold}Summary:${c.reset} ${total} issue(s) in ${result.scannedFiles.length} file(s) — ${result.durationMs}ms`)
    if (critical) console.log(`  ${c.red}${critical} critical${c.reset}`)
    if (high)     console.log(`  ${c.red}${high} high${c.reset}`)
    if (medium)   console.log(`  ${c.yellow}${medium} medium${c.reset}`)
    if (low)      console.log(`  ${c.blue}${low} low${c.reset}`)
    if (info)     console.log(`  ${c.dim}${info} info${c.reset}`)
    console.log()
    printNotes(result.notes)
    process.exit(critical > 0 || high > 0 ? 1 : 0)
  } catch (err) { console.error(`${c.red}Error:${c.reset}`, err); process.exit(2) }
}
main()