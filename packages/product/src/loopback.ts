export function isLoopback(url: URL) {
  return url.hostname === "localhost" || url.hostname === "[::1]" || url.hostname.startsWith("127.") &&
    /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
}

export function allowsOrigin(url: URL, allowedOrigins?: readonly string[]) {
  return allowedOrigins === undefined || isLoopback(url) || allowedOrigins.includes(url.origin.replace(/^ws(s?):/, "http$1:"))
}

export const networkRevoked = "LOGINOM_NETWORK_REVOKED"
