export * as Wildcard from "./wildcard.js"

export const caseInsensitive = () => typeof process !== "undefined" && process.platform === "win32"

/** Separates the optional trailing space and wildcard from the rest of the glob. */
export function parts(pattern: string) {
  const normalized = pattern.replaceAll("\\", "/")
  const optionalTail = normalized.endsWith(" *")
  return { body: optionalTail ? normalized.slice(0, -2) : normalized, optionalTail }
}

export function match(input: string, pattern: string, ignoreCase = caseInsensitive()) {
  const normalized = input.replaceAll("\\", "/")
  const { body, optionalTail } = parts(pattern)
  const escaped = body
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")

  return new RegExp("^" + escaped + (optionalTail ? "( .*)?" : "") + "$", ignoreCase ? "si" : "s").test(normalized)
}
