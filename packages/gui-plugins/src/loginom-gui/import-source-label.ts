// Files uploaded to the Loginom server are stored as `<sha256>-<number>-<name>`; a person knows only the name.
const uploadPrefix = /(?<![0-9a-f])[0-9a-f]{64}-\d+-/gi

export function uploadName(text: string) {
  return text.replace(uploadPrefix, "")
}

export function importSourceLabel(value: string | undefined): string | undefined {
  return value
    ?.split("|")
    .map((source) => {
      const candidate = source.trim()
      const relativeUrl = candidate.startsWith("//")
      const uploaded = candidate.match(/[\\/][0-9a-f]{64}-\d+-([^\\/?#]+)$/i)

      if (uploaded) return uploaded[1]

      if (/^[a-z]:[\\/]/i.test(candidate)) return source
      const url = URL.parse(relativeUrl ? `https:${candidate}` : candidate)

      if (!url || (!url.hostname && url.protocol !== "file:"))
        return relativeUrl || /^[a-z][\w+.-]*:\/\//i.test(candidate) || /^https?:/i.test(candidate) ? "—" : source

      url.username = ""
      url.password = ""
      url.search = ""
      url.hash = ""

      return relativeUrl ? url.href.slice("https:".length) : url.href
    })
    .join("|")
}
