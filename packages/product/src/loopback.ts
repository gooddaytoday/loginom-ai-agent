export function isLoopback(url: URL) {
  return url.hostname === "localhost" || url.hostname === "[::1]" || url.hostname.startsWith("127.") &&
    /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
}
