// Safe Loginom Studio 7.4.2 login helper for Playwright QA scripts.
// Handles ExtJS readonly password inputs and strips Playwright call logs so
// credential values never appear in local run logs or error messages.

const AVATAR = '[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]'
const USERNAME = '[data-tid="LoginForm;Login;edtUsername"] input'
const PASSWORD = '[data-tid="LoginForm;Login;edtPassword"] input'
const SUBMIT = '[data-tid="LoginForm;Login;btnLogin"]'

function fail(phase) {
  return new Error(`STUDIO_LOGIN_FAILED:${phase}`)
}

export async function safeStudioLogin(page, credentials, options = {}) {
  const timeout = Number.isFinite(options.timeout) ? options.timeout : 30_000
  const username = credentials?.username
  const password = credentials?.password ?? ""
  if (typeof username !== "string" || !username.trim()) throw fail("invalid_username")
  if (typeof password !== "string") throw fail("invalid_password")

  const avatar = page.locator(AVATAR)
  const userInput = page.locator(USERNAME)
  const passInput = page.locator(PASSWORD)

  try {
    await avatar.or(userInput).first().waitFor({ state: "visible", timeout })
  } catch {
    throw fail("form_wait")
  }
  if (await avatar.isVisible()) return { authenticated: true, alreadyAuthenticated: true }

  try {
    await userInput.fill(username, { timeout })
    await userInput.press("Tab", { timeout })
  } catch {
    throw fail("username")
  }

  // Studio 7.4.2 keeps edtPassword readonly until username lookup finishes; fall back
  // to ExtJS setValue via evaluate argument so Playwright never echoes the secret.
  try {
    await fillPasswordSafely(page, passInput, password, timeout)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("STUDIO_LOGIN_FAILED:")) throw error
    throw fail("password")
  }

  try {
    await page.locator(SUBMIT).click({ timeout })
    await avatar.waitFor({ state: "visible", timeout })
  } catch {
    throw fail("submit")
  }
  return { authenticated: true, alreadyAuthenticated: false }
}

async function fillPasswordSafely(page, passInput, password, timeout) {
  const readonly = await passInput.getAttribute("readonly", { timeout: Math.min(timeout, 5_000) })
  if (readonly === null) {
    await passInput.fill(password, { timeout })
    return
  }
  const applied = await page.evaluate((secret) => {
    const host = document.querySelector('[data-tid="LoginForm;Login;edtPassword"]')
    const cmp = host && globalThis.Ext?.getCmp?.(host.id)
    if (cmp?.setValue) {
      cmp.setReadOnly?.(false)
      cmp.setValue(secret)
      return true
    }
    const input = host?.querySelector("input")
    if (!input) return false
    input.removeAttribute("readonly")
    input.value = secret
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.dispatchEvent(new Event("change", { bubbles: true }))
    return true
  }, password)
  if (!applied) throw fail("password")
}
