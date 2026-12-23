// Files uploaded to the Loginom server are stored as `<sha256>-<number>-<name>`; a person knows only the name.
const uploadPrefix = /(?<![0-9a-f])[0-9a-f]{64}-\d+-/gi

export function uploadName(text: string) {
  return text.replace(uploadPrefix, "")
}

// A receipt shortens a long caption, which can leave nothing of the name but a piece of the hash.
const brokenHash = /(?<![0-9a-f])(?:[0-9a-f]{8,}(?:-\d*)?-?(?:…|\.{3})|[0-9a-f]{32,})/i

/** A node caption or file name as a person knows it, or nothing when only an upload hash is left of it. */
export function readableName(text: string | undefined) {
  if (!text) return

  const name = uploadName(text).trim()

  if (name && !brokenHash.test(name)) return name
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
