export function sanitizeErrorUrl(href: string) {
  if (!URL.canParse(href)) {
    return href.split(/[?#]/, 1)[0] ?? ""
  }
  const parsed = new URL(href)
  parsed.username = ""
  parsed.password = ""
  parsed.search = ""
  parsed.hash = ""
  return parsed.href
}
