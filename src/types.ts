// ─── Core types for hallint ───────────────────────────────────────────────────

export type Severity = "critical" | "high" | "medium" | "low" | "info"
export type DetectionLayer = "regex" | "ast" | "llm"
export type Language = "js" | "ts" | "jsx" | "tsx" | "py" | "go" | "ruby"

export interface Rule {
  id: string
  message: string
  severity: Severity
  languages: Language[]
  layer: DetectionLayer
  pattern?: RegExp
  fix?: string
  docs?: string
  match?: (source: string, filePath: string, config?: ScanConfig, project?: ProjectContext) => RuleMatch[]
}

/** What a scan learned about the whole project, for rules that need more than one file. */
export interface ProjectContext {
  /** True when every mount of this router that the scan could see sits behind auth. */
  isProtected(filePath: string, routerName: string): boolean
}

export interface RuleMatch {
  line: number
  column?: number
  snippet?: string
}

export interface Finding {
  ruleId: string
  severity: Severity
  message: string
  fix?: string
  docs?: string
  filePath: string
  line: number
  column?: number
  snippet?: string
  llmExplanation?: string
}

export type RuleSet = "recommended" | "all" | Rule[]

export interface LLMConfig {
  provider: "openai" | "anthropic" | "ollama"
  model?: string
  apiKey?: string
  baseUrl?: string
}

export interface ScanConfig {
  files: string | string[]
  rules?: RuleSet
  llm?: LLMConfig
  minSeverity?: Severity
  ignore?: string[]
  /**
   * Route paths that are intentionally public and should not be flagged
   * by the missing-auth-check rule.
   * Supports exact strings and regex patterns.
   * @example publicRoutes: ["/health", "/login", /^\/api\/docs/]
   */
  publicRoutes?: Array<string | RegExp>
  /**
   * Extra names that are routers or apps, for missing-auth-check. Use it when a router
   * has a name hallint does not recognise, such as one imported from another file.
   * @example routers: ["api", "server"]
   */
  routers?: string[]
}

/** Something hallint saw but cannot check yet, such as a route written in a form it does not understand. */
export interface ScanNote {
  filePath: string
  line: number
  message: string
}

export interface ScanResult {
  findings: Finding[]
  scannedFiles: string[]
  durationMs: number
  summary: Record<Severity, number>
  /** Routes hallint could not check. Notes never change the exit code. */
  notes: ScanNote[]
}