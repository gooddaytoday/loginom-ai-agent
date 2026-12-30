export function observeLoginomWindow({ page, openedAt, busy, readPackage, publish, signal }, interval = 2_000) {
  if (page.isClosed() || signal.aborted) return
  let stopped = false
  let timer
  let cdp
  let samplingBounds = false
  let minimized = false
  let packageInfo = null
  let previous

  function update() {
    if (stopped) return
    const snapshot = { openedAt, state: busy() ? "busy" : minimized ? "minimized" : "open", package: packageInfo }
    const current = JSON.stringify(snapshot)
    if (current === previous) return
    previous = current
    publish(snapshot)
  }

  function stop() {
    stopped = true
    clearTimeout(timer)
    page.off("close", stop)
    signal.removeEventListener("abort", stop)
    detach()
    publish(null)
  }

  function detach() {
    const session = cdp
    cdp = undefined
    void session?.detach().catch(() => undefined)
  }

  async function sampleBounds() {
    samplingBounds = true
    try {
      cdp ??= await page.context().newCDPSession(page)
      if (stopped) {
        detach()
        return
      }
      const { bounds } = await cdp.send("Browser.getWindowForTarget")
      minimized = bounds.windowState === "minimized"
      update()
    } catch {
      // A failed bounds read does not establish that Chromium closed.
      detach()
    } finally {
      samplingBounds = false
    }
  }

  async function sample() {
    // A stalled native window query must not block package observations.
    if (!samplingBounds) void sampleBounds()
    if (!busy()) {
      // Undefined means the current package could not be observed.
      const observed = await readPackage().catch(() => undefined)
      if (observed !== undefined) packageInfo = observed
      update()
    }
    if (!stopped) timer = setTimeout(sample, interval).unref()
  }

  page.once("close", stop)
  signal.addEventListener("abort", stop, { once: true })
  update()
  void sample()
  return update
}
