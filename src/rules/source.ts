// Small lexical helpers for the multi-line rules. Not a parser — a real AST layer
// is on the roadmap. These only need to know what is code and what is not.

function quoteEnd(s: string, start: number): number {
  for (let i = start + 1; i < s.length && s[i] !== "\n"; i++) {
    if (s[i] === "\\") i++
    else if (s[i] === s[start]) return i
  }
  return -1
}

function templateEnd(s: string, start: number): number {
  let depth = 0
  for (let i = start + 1; i < s.length; i++) {
    const c = s[i]
    if (c === "\\") i++
    else if (depth === 0) {
      if (c === "`") return i
      if (c === "$" && s[i + 1] === "{") { depth = 1; i++ }
    }
    else if (c === "{") depth++
    else if (c === "}") depth--
    else if (c === '"' || c === "'" || c === "`") {
      const end = c === "`" ? templateEnd(s, i) : quoteEnd(s, i)
      if (end > i) i = end
    }
  }
  return -1
}

function regexEnd(s: string, start: number): number {
  let inClass = false
  for (let i = start + 1; i < s.length && s[i] !== "\n"; i++) {
    if (s[i] === "\\") i++
    else if (s[i] === "[") inClass = true
    else if (s[i] === "]") inClass = false
    else if (s[i] === "/" && !inClass) return i
  }
  return -1
}

// A "/" starts a regex literal (not a division) only after these.
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{;+*%~^-]|=>|\b(?:return|typeof|case|delete|void|yield|await))$/

/**
 * Blank out comments and the contents of string, template and regex literals.
 * Length and newlines are preserved, so indexes and line numbers still line up.
 */
export function maskSource(source: string): string {
  const out = source.split("")
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === "/" && source[i + 1] === "/") {
      const newline = source.indexOf("\n", i)
      const end = newline === -1 ? source.length : newline
      blank(i, end)
      i = end - 1
    } else if (c === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2)
      const end = close === -1 ? source.length : close + 2
      blank(i, end)
      i = end - 1
    } else {
      let end = -1
      if (c === '"' || c === "'") end = quoteEnd(source, i)
      else if (c === "`") end = templateEnd(source, i)
      else if (c === "/" && BEFORE_REGEX.test(out.slice(Math.max(0, i - 40), i).join("").trimEnd()))
        end = regexEnd(source, i)
      if (end > i) { blank(i + 1, end); i = end }
    }
  }
  return out.join("")
}

/** Index of the "}" closing the "{" at `open`, or the end of the source. */
export function matchingBrace(masked: string, open: number): number {
  let depth = 0
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === "{") depth++
    else if (masked[i] === "}" && --depth === 0) return i
  }
  return masked.length
}

/** Top-level arguments of the call whose "(" is at `open`, as [start, end) ranges. */
export function callArgs(masked: string, open: number): [number, number][] {
  const args: [number, number][] = []
  let depth = 0
  let start = open + 1
  for (let i = open; i < masked.length; i++) {
    const c = masked[i]
    if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") {
      if (--depth === 0) {
        if (masked.slice(start, i).trim()) args.push([start, i])
        return args
      }
    } else if (c === "," && depth === 1) {
      args.push([start, i])
      start = i + 1
    }
  }
  return []
}

export function lineAt(source: string, index: number): number {
  return source.slice(0, index).split("\n").length
}
