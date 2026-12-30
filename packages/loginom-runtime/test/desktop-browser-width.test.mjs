import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { placeBrowserWindow, prepareBrowserWindow } from "../src/browser-window.mjs"
import { loginBrowser } from "../src/connection-check.mjs"

const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER

test("Desktop preserves 1280 CSS pixels with native X11 window decorations", {
  skip: process.platform !== "linux" || !process.env.DISPLAY || !browserPath || process.env.LOGINOM_DOCK_TEST_HEADED !== "1",
  timeout: 30000,
}, async t => {
  const profile = await mkdtemp(join(tmpdir(), "desktop-width-"))
  const server = createServer((_, response) => {
    response.setHeader("Content-Type", "text/html")
    response.end(`<!doctype html>
      <div data-tid="LoginForm;Login;edtUsername"><input id="user"></div>
      <div data-tid="LoginForm;Login;edtPassword"><input type="password"></div>
      <button data-tid="LoginForm;Login;btnLogin" onclick="login()">Sign in</button>
      <script>
        function login() {
          window.bg = {app:{Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:{
            UserName: document.getElementById('user').value,
          }}}}}}};
          document.body.innerHTML = '<button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">user</button>';
        }
      </script>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  let context

  try {
    // Run this headed test on a 1280x900 X11 display with Openbox to exercise the frame adjustment.
    const bounds = { x: 0, y: 0, width: 1280, height: 899 }
    let baseline
    const login = await loginBrowser({
      browserPath, profile, keepOpen: true, desktopWindow: true, windowBounds: bounds, signal: t.signal,
      candidate: { url: `http://127.0.0.1:${server.address().port}/`, username: "user", password: "fixture-password" },
      onContextCreated: browser => { context = browser },
      onWindowPage: async page => { baseline = await prepareBrowserWindow(page, bounds, t.signal) },
    })
    const { page } = login
    const workArea = await page.evaluate(() => [screen.availLeft, screen.availTop, screen.availWidth, screen.availHeight])
    if (workArea.join(",") !== "0,0,1280,900") {
      t.skip("Requires a 1280x900 X11 work area")
      return
    }

    assert.equal(page.viewportSize(), null)
    assert.equal(await page.evaluate(() => innerWidth), 1280, "startup")
    const placed = await placeBrowserWindow(page, bounds, { baseline, shutdown: t.signal })
    assert.deepEqual(placed, baseline, "explicit Show keeps the usable placement")
    assert.equal(await page.evaluate(() => innerWidth), 1280, "explicit Show")
  } finally {
    await context?.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await rm(profile, { recursive: true, force: true })
  }
})
