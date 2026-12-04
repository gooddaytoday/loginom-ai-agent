import { pathToFileURL } from "node:url"
import { resolve } from "node:path"

const { action, account, homeFolder, folder, csv, requiredNames } = JSON.parse(await readStdin())
let browser, page, avatar, control, modalButton
let stage = "launch"
let result = null
let error = null

try {
  const { chromium } = await import(pathToFileURL(resolve(process.env.STUDIO_EVAL_PLAYWRIGHT)).href)
  browser = await chromium.launch({ executablePath: process.env.STUDIO_EVAL_BROWSER, timeout: 20_000 })
  page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })
  page.setDefaultTimeout(14_000)
  // Use Studio's normal browser-download fallback in headless Chromium.
  await page.addInitScript(() => { delete window.showSaveFilePicker })
  control = (key) => page.locator(`[data-tid=${JSON.stringify(key)}]:visible`).first()
  const suffix = (key) => page.locator(`[data-tid$=${JSON.stringify(key)}]:visible`)
  const dialog = page.locator(".x-message-box:visible").first()
  modalButton = (key) => page.locator(`[data-tid^="msgbox"][data-tid$=";tlb;${key}"]:visible`)
  const ok = modalButton("ok")
  const password = control("LoginForm;Login;edtPassword").locator("input:visible").first()
  avatar = control("MF;cntMain;tlbMainToolbar;btnAvatar")
  const server = "Сервер>Файлы"
  const home = `${server}>${homeFolder}`
  const table = suffix("FileStorageForm;pnlFileStorage;tbl")
  const row = (name) => table.locator("[data-tid*='FileStorageForm;colName_']:visible").filter({
    hasText: new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`),
  })
  const breadcrumb = (location) => suffix(`cnrNaviMode;b.s_${location}`)
  const entries = async () => (await table.locator("[data-tid*='FileStorageForm;colName_']:visible").allTextContents())
    .map(name => name.trim()).filter(name => name !== "..")
  const button = (name) => suffix(`FileStorageForm;btn${name}`)
  const openFolder = async () => {
    await row(folder).dblclick()
    await breadcrumb(`${home}>${folder}`).waitFor()
    await table.waitFor()
  }
  const download = async (name) => {
    stage = "select one CSV for Studio download"
    const checkbox = row(name).locator("xpath=ancestor::tr[1]").locator("[data-tid*=';colCheck_']:visible")
    await checkbox.click()
    stage = "start browser download from Studio"
    const pending = page.waitForEvent("download")
    void pending.catch(() => {})
    await button("Download").click()
    const item = suffix("FileStorageForm;mniDownload")
    const choice = await Promise.race([pending.then(() => false), item.waitFor().then(() => true)])
    if (choice) await item.click()
    stage = "read downloaded CSV bytes"
    const stream = await (await pending).createReadStream()
    const bytes = Buffer.concat(await Array.fromAsync(stream)).toString("base64")
    await checkbox.click()
    return bytes
  }

  stage = "navigate to configured Studio URL"
  const url = new URL(account.url)
  if (url.protocol !== "https:" || url.username || url.password) throw Error()
  if (["/", "/app"].includes(url.pathname)) url.pathname = "/app/"
  url.searchParams.set("testable", "true")
  await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30_000 })
  if (new URL(page.url()).origin !== url.origin) throw Error()

  stage = "Studio sign-in"
  await control("LoginForm;Login;edtUsername").locator("input:visible").first().fill(account.username)
  await password.click()
  await password.fill(account.password)
  await control("LoginForm;Login;btnLogin").click()
  await avatar.waitFor({ timeout: 25_000 })

  const dismissStartupNotice = async () => {
    if (await dialog.isVisible() && /PublishedPackages|NodeIndex|LoadPublishedFileNames/.test(await dialog.innerText())) {
      await ok.click()
      await dialog.waitFor({ state: "hidden" })
    }
  }
  await dismissStartupNotice()

  const tree = control("MF;MapTreeForm;tree")
  const homeRow = control(`MF;MapTreeForm;colNavigation_${home};TreeText`)
  const filesExpander = control(`MF;MapTreeForm;colNavigation_${server};TreeExpander`)
  const openHome = async () => {
    stage = "open private File Storage"
    for (let pass = 0; pass < 6 && !await breadcrumb(home).isVisible(); pass++) {
      await dismissStartupNotice()
      try {
        if (!await tree.isVisible()) await control("MF;cntMain;tlbMainToolbar;btnNavigator").click({ timeout: 4_000 })
        await homeRow.or(filesExpander).or(dialog).first().waitFor({ timeout: 4_000 })
        if (await dialog.isVisible()) continue
        if (!await homeRow.isVisible()) await filesExpander.click({ timeout: 4_000 })
        await homeRow.or(dialog).first().waitFor({ timeout: 4_000 })
        if (await dialog.isVisible()) continue
        await homeRow.click({ timeout: 4_000 })
        await breadcrumb(home).or(dialog).first().waitFor({ timeout: 4_000 })
      } catch (cause) {
        // Startup notifications can replace the navigation tree during a click.
        if (cause?.name !== "TimeoutError" || pass === 5) throw cause
      }
    }
    await breadcrumb(home).waitFor()
    stage = "find File Storage table in personal folder"
    await table.waitFor()
  }
  await openHome()

  if (action === "prepare") {
    stage = "read Studio version from About"
    await dismissStartupNotice()
    await avatar.click()
    await control("MF;AppMenuForm;btnAbout").click()
    await breadcrumb("Сервер>О_программе").waitFor()
    const about = await page.locator("body").innerText()
    const version = about.match(/\b\d+\.\d+\.\d+\b/u)?.[0]
    if (!version) throw Error()
    const edition = about.match(/\b(?:Enterprise|Standard|Community|Team|Personal)\b/u)?.[0] ?? null
    await openHome()

    stage = "create empty attempt folder"
    if (await row(folder).count()) throw Error()
    await button("CreateDirectory").click()
    stage = "fill Studio folder name"
    const prompt = "[data-tid^='msgbox'][data-tid$='cnt;cnt;txt']"
    await page.locator(`input${prompt}:visible, ${prompt} input:visible`).first().fill(folder)
    stage = "confirm Studio folder creation"
    await ok.click()
    stage = "open new attempt folder"
    await openFolder()
    if ((await entries()).length) throw Error()

    stage = "upload and read back original CSV"
    await page.locator("[data-tid$='FileStorageForm;tbrActions'] input[type=file]").setInputFiles({
      name: requiredNames[0], mimeType: "text/csv", buffer: Buffer.from(csv, "base64"),
    })
    await row(requiredNames[0]).waitFor()
    const names = await entries()
    if (names.length !== 1 || names[0] !== requiredNames[0] || await download(requiredNames[0]) !== csv)
      throw Error()
    result = { version, edition }
  } else if (action === "observe") {
    stage = "read current contents in a fresh Studio session"
    await openFolder()
    const names = await entries()
    stage = "download expected entries from Studio"
    const files = []
    for (const name of names) {
      files.push({ name, ...(requiredNames.includes(name) && { base64: await download(name) }) })
    }
    result = { files }
  } else if (action === "inspect") {
    stage = "open fresh attempt folder and enumerate entries"
    await openFolder()
    const files = []
    for (const name of await entries()) {
      stage = "download observed CSV from Studio"
      files.push({ name, bytes: requiredNames.includes(name) ? await download(name) : undefined })
    }
    result = { files }
  } else if (action === "cleanup") {
    stage = "delete only the unique attempt folder and verify absence"
    const owned = row(folder)
    if (await owned.count()) {
      await table.locator(`[data-tid$="FileStorageForm;colDelete_${folder}"] img:visible`).click()
      const yes = modalButton("yes")
      await yes.waitFor()
      if (!/удал/iu.test(await dialog.innerText())) throw Error()
      await yes.click()
      await owned.waitFor({ state: "hidden" })
    }
    result = { removed: true }
  } else {
    stage = "invalid Studio action"
    throw Error()
  }
} catch (cause) {
  // Browser errors may include form values and private URLs.
  error = `${stage}: ${cause?.name === "TimeoutError" ? "Studio UI timeout" : "Studio check failed"}`
} finally {
  try {
    if (await avatar?.isVisible()) {
      const cancel = modalButton("cancel")
      const no = modalButton("no")
      const ok = modalButton("ok")
      if (await cancel.isVisible()) await cancel.click({ timeout: 3_000 })
      else if (await no.isVisible()) await no.click({ timeout: 3_000 })
      else if (await ok.isVisible()) await ok.click({ timeout: 3_000 })
      await avatar.click({ timeout: 5_000 })
      await control("MF;AppMenuForm;btnLogOut").click({ timeout: 5_000 })
      await control("LoginForm;Login;btnLogin").waitFor({ timeout: 12_000 })
    }
  } catch {
    error ??= "Studio sign-out was not confirmed"
  } finally {
    await browser?.close()
  }
}
process.stdout.write(JSON.stringify({ result, error }))
process.exitCode = error ? 2 : 0

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString("utf8")
}
