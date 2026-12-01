import { BrowserWindow, screen } from "electron"

const chooseScript = `new Promise(resolve => {
  document.querySelector("form").addEventListener("click", ({ target }) => {
    if (target instanceof HTMLButtonElement) resolve(target.value)
  })
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return
    event.preventDefault()
    resolve()
  })
})`

function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
}

export async function showQuitDialog<Decision extends string>(input: {
  parent?: BrowserWindow
  title: string
  message: string
  choices: readonly { value: Decision; label: string }[]
  cancel: Decision
}) {
  const { parent, title, message, choices, cancel } = input
  const display = parent ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay()
  const window = new BrowserWindow({
    ...(parent ? { parent, modal: true } : {}),
    title,
    width: Math.min(500, display.workAreaSize.width - 24),
    height: Math.min(330, display.workAreaSize.height - 32),
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })

  const buttons = choices.map(({ value, label }) => `<button type="button" value="${escapeHtml(value)}"
    ${value === cancel ? "autofocus" : ""}>${escapeHtml(label)}</button>`).join("")
  const html = `<!doctype html>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'">
    <title>${escapeHtml(title)}</title>
    <style>
      :root { color-scheme: light dark; font: 16px system-ui, sans-serif; }
      * { box-sizing: border-box; }
      body { margin: 0; height: 100dvh; display: flex; flex-direction: column; padding: 18px; gap: 16px; }
      main { min-height: 0; overflow: auto; overflow-wrap: anywhere; }
      h1 { font-size: 18px; margin: 0 0 8px; }
      p { margin: 0; }
      form { margin-top: auto; display: grid; gap: 8px; }
      button { min-height: 36px; font: inherit; overflow-wrap: anywhere; }
    </style>
    <main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main>
    <form>${buttons}</form>`

  return new Promise<Decision>((resolve) => {
    let decision = cancel
    window.once("closed", () => resolve(decision))
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    window.webContents.on("will-navigate", (event) => event.preventDefault())
    window.webContents.once("render-process-gone", () => window.close())
    void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .then(async () => {
        if (window.isDestroyed()) return
        const selected = window.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: chooseScript }])
        window.show()
        const value: unknown = await selected
        decision = choices.find((choice) => choice.value === value)?.value ?? cancel
      })
      .catch(() => undefined)
      .finally(() => { if (!window.isDestroyed()) window.close() })
  })
}
