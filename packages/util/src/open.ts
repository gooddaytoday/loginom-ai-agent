import open from "open"
import { NetworkGate } from "./network-gate.js"

export function openUrl(input: string) {
  const url = URL.canParse(input) ? new URL(input) : undefined
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:"))
    return Promise.reject(new Error(`Only http and https links can be opened in the browser: ${input}`))
  // Loginom AI Agent, closed contour: the browser would connect in the app's place.
  try {
    NetworkGate.admitNow(url)
  } catch (error) {
    return Promise.reject(error)
  }
  return open(url.href)
}

export function openPath(path: string) {
  return open(path)
}
