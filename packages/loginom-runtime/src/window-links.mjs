const wait = 5_000

// In the web service the person sees the Loginom window as a picture without the browser's tabs: a second tab would cover
// Loginom with no way back. So every new tab is closed and its address goes to the person's own browser.
export async function sendLinksOut(context, page, origin, onLink) {
  const cdp = await context.newCDPSession(page)
  const opening = new Map()
  let asked

  const take = (targetId, url) => {
    clearTimeout(opening.get(targetId))
    opening.delete(targetId)
    if (isWeb(url)) onLink(url)
    void cdp.send("Target.closeTarget", { targetId }).catch(() => undefined)
  }
  // A slow site leaves its tab blank until it answers, so its address is taken from the click. Loginom's own may be a
  // download, which closes its tab by itself and must not be cut short.
  cdp.on("Page.windowOpen", ({ url }) => {
    asked = isWeb(url) && new URL(url).origin !== origin ? url : undefined
  })
  await cdp.send("Page.enable")
  // Chromium first reports the targets that are already there. They are not new.
  await cdp.send("Target.setDiscoverTargets", { discover: true })
  cdp.on("Target.targetCreated", ({ targetInfo: { targetId, type } }) => {
    if (type !== "page") return
    const url = asked
    asked = undefined
    if (url) return take(targetId, url)
    opening.set(targetId, setTimeout(() => take(targetId), wait).unref())
  })
  cdp.on("Target.targetInfoChanged", ({ targetInfo: { targetId, url } }) => {
    if (opening.has(targetId) && url && url !== "about:blank") take(targetId, url)
  })
  cdp.on("Target.targetDestroyed", ({ targetId }) => {
    clearTimeout(opening.get(targetId))
    opening.delete(targetId)
  })
}

// A file the person downloads in that window would stay on the server. `busy` tells the agent's own downloads apart.
export function sendDownloadsOut(page, busy, onFile) {
  page.on("download", async (download) => {
    if (busy()) return
    const path = await download.path().catch(() => undefined)
    if (path) onFile({ path, name: download.suggestedFilename() })
  })
}

const isWeb = (url) => /^https?:/.test(url)
