import { pathToFileURL } from "node:url"
import { resolve } from "node:path"
import { buildScenarioFixture, probeScenarioLink } from "./scn-02-ui.mjs"
import { completeStorageInventory, verifyCleanupContents } from "./storage-inventory.mjs"

const { action, account, homeFolder, folder, csv, requiredNames, scenario, fixtureResources, probe, watchRename } = JSON.parse(await readStdin())
let browser, page, avatar, control, modalButton
let stage = "launch"
let result = null
let error = null
let folderCreation = "not-requested"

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
  const homePath = `/${homeFolder}`
  const attemptPath = `${homePath}/${folder}`
  const storagePanel = suffix("FileStorageForm;pnlFileStorage")
  const table = suffix("FileStorageForm;pnlFileStorage;tbl")
  const row = (name) => table.locator("[data-tid*='FileStorageForm;colName_']:visible").filter({
    hasText: new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`),
  })
  const breadcrumb = (location) => suffix(`cnrNaviMode;b.s_${location}`)
  const button = (name) => suffix(`FileStorageForm;btn${name}`)
  const readInventory = async (location, path) => {
    await breadcrumb(location).waitFor()
    const watch = await table.evaluateHandle(watchFileStore, path)
    try {
      await page.waitForFunction(observer => observer.store.isLoading() === false, watch)
      await watch.evaluate(observer => { observer.armed = true })
      await button("Refresh").click()
      await page.waitForFunction(observer => observer.loaded !== null && observer.store.isLoading() === false, watch)
      const snapshot = await watch.evaluate(observer => {
        if (!observer.bound()) return null
        const { store } = observer
        const records = store.getRange()
        const data = store.getData()
        const members = new Set(records)
        if (!Array.isArray(data?.items) || data.items.length !== members.size ||
          data.items.some(record => !members.has(record)) || records.some(record => !record.isModel)) return null
        return {
          loaded: observer.loaded,
          loading: store.isLoading(),
          buffered: store.isBufferedStore,
          filtered: store.isFiltered(),
          count: store.getCount(),
          total: store.getTotalCount(),
          records: records.map(({ data: { FileName, FilePath, Type } }) => ({ FileName, FilePath, Type })),
        }
      })
      await breadcrumb(location).waitFor()
      const inventory = completeStorageInventory(snapshot, path)
      if (!inventory) throw Error(snapshot?.loaded === false ? "STUDIO_FILE_REFRESH_FAILED" : "STUDIO_FILE_INVENTORY_INCOMPLETE")
      return inventory
    } finally {
      await watch.evaluate(observer => observer.detach()).catch(() => {})
      await watch.dispose()
    }
  }
  const revealRow = async (name) => {
    const cell = row(name)
    if (!await cell.count()) {
      // The inventory is complete even when the Grid has not rendered this row.
      await storagePanel.evaluate((element, entry) => {
        const panel = globalThis.Ext?.getCmp?.(element.id)
        const record = panel?.getStore?.()?.getRange?.()?.find(row => row.data?.FileName === entry)
        if (record) panel.ensureVisible?.(record)
      }, name)
    }
    await cell.waitFor()
    return cell
  }
  const openFolder = async () => {
    await (await revealRow(folder)).dblclick()
    await breadcrumb(`${home}>${folder}`).waitFor()
    await table.waitFor()
  }
  const download = async (name) => {
    stage = "select one file for Studio download"
    const checkbox = (await revealRow(name)).locator("xpath=ancestor::tr[1]").locator("[data-tid*=';colCheck_']:visible")
    await checkbox.click()
    stage = "start browser download from Studio"
    const pending = page.waitForEvent("download")
    void pending.catch(() => {})
    await button("Download").click()
    const item = suffix("FileStorageForm;mniDownload")
    const choice = await Promise.race([pending.then(() => false), item.waitFor().then(() => true)])
    if (choice) await item.click()
    stage = "read downloaded file bytes"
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
    if ((await readInventory(home, homePath)).some(entry => entry.name === folder))
      throw Error("STUDIO_FILE_ATTEMPT_CONFLICT")
    await button("CreateDirectory").click()
    stage = "fill Studio folder name"
    const prompt = "[data-tid^='msgbox'][data-tid$='cnt;cnt;txt']"
    await page.locator(`input${prompt}:visible, ${prompt} input:visible`).first().fill(folder)
    stage = "confirm Studio folder creation"
    folderCreation = "unknown"
    await ok.click()
    await dialog.waitFor({ state: "hidden" })
    stage = "open new attempt folder"
    await openFolder()
    if ((await readInventory(`${home}>${folder}`, attemptPath)).length || await dialog.isVisible()) throw Error()
    folderCreation = "confirmed"

    stage = "upload and read back original CSV"
    await page.locator("[data-tid$='FileStorageForm;tbrActions'] input[type=file]").setInputFiles({
      name: requiredNames[0], mimeType: "text/csv", buffer: Buffer.from(csv, "base64"),
    })
    await row(requiredNames[0]).waitFor()
    const contents = await readInventory(`${home}>${folder}`, attemptPath)
    if (contents.length !== 1 || contents[0].name !== requiredNames[0] || contents[0].type !== 0 ||
      await download(requiredNames[0]) !== csv)
      throw Error()
    result = { version, edition }
    if (scenario) {
      stage = "create scenario fixture"
      const packagePath = `${attemptPath}/${scenario}`
      if (fixtureResources) {
        const { buildLinkedScenarioFixture } = await import("./scn-03-ui.mjs")
        stage = "sign out from fixture marker setup"
        await avatar.click()
        await control("MF;AppMenuForm;btnLogOut").click()
        await password.waitFor()
        let readGraph
        if (watchRename) {
          const { readRenameGraph } = await import("./scn-05-ui.mjs")
          readGraph = async page => {
            const rename = await page.evaluate(readRenameGraph)
            if (!rename) throw Error()
            return { nodes: rename.nodes, links: rename.links.map(link => link.id), ports: [], rename }
          }
        }
        result.graph = await buildLinkedScenarioFixture(account, packagePath, fixtureResources, step => { stage = step }, readGraph)
      } else {
        result.graph = await buildScenarioFixture(page, packagePath)
      }
      if (probe) {
        stage = "observe controlled scenario link"
        result.probe = await probeScenarioLink(page, result.graph)
      }
    }
  } else if (action === "inspect") {
    stage = "read complete inventory of the attempt's parent folder"
    const parent = await readInventory(home, homePath)
    const folderPresent = parent.some(entry => entry.name === folder && entry.type === 1)
    const files = []
    if (folderPresent) {
      stage = "open attempt folder and read complete inventory"
      await openFolder()
      for (const { name, type } of await readInventory(`${home}>${folder}`, attemptPath)) {
        const bytes = type === 0 && requiredNames.includes(name) ? await download(name) : undefined
        files.push({ name, bytes })
      }
    }
    result = { folderPresent, files }
  } else if (action === "cleanup") {
    stage = "read complete inventory before deleting owned attempt folder"
    const attemptFolderPresent = async () => {
      const entries = (await readInventory(home, homePath)).filter(entry => entry.name === folder)
      if (entries.length > 1 || entries.some(entry => entry.type !== 1))
        throw Error("STUDIO_FILE_ATTEMPT_CONFLICT")
      return entries.length === 1
    }
    if (await attemptFolderPresent()) {
      stage = "verify ownership of the current attempt folder"
      await openFolder()
      const contents = await readInventory(`${home}>${folder}`, attemptPath)
      const fixtures = new Set(scenario ? [scenario, scenario.replace(/\.lgp$/u, ".~lgp")] : [])
      if (contents.some(entry => fixtures.has(entry.name) && entry.type !== 0) ||
        !await verifyCleanupContents(contents.filter(entry => !fixtures.has(entry.name)), requiredNames, csv, download))
        throw Error("STUDIO_FILE_ATTEMPT_OWNERSHIP_UNCONFIRMED")
      stage = "recheck the attempt folder in its parent"
      await breadcrumb(home).click()
      await breadcrumb(`${home}>${folder}`).waitFor({ state: "hidden" })
      if (await attemptFolderPresent()) {
        stage = "delete only the unique attempt folder"
        await revealRow(folder)
        await table.locator(`[data-tid$="FileStorageForm;colDelete_${folder}"] img:visible`).click()
        const yes = modalButton("yes")
        await yes.waitFor()
        if (!/удал/iu.test(await dialog.innerText())) throw Error()
        await yes.click()
        await dialog.waitFor({ state: "hidden" })
      }
    }
    result = { requested: true }
  } else if (action === "verify-cleanup") {
    stage = "confirm attempt folder absence in a fresh complete inventory"
    result = { removed: !(await readInventory(home, homePath)).some(entry => entry.name === folder) }
  } else {
    stage = "invalid Studio action"
    throw Error()
  }
} catch (cause) {
  // Browser errors may include form values and private URLs.
  const detail = cause?.name === "TimeoutError" ? "Studio UI timeout" :
    /^STUDIO_FILE_[A-Z_]+$/u.test(cause?.message ?? "") ? cause.message : "Studio check failed"
  error = `${stage}: ${detail}`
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
      const login = control("LoginForm;Login;btnLogin")
      await login.or(no).first().waitFor({ timeout: 12_000 })
      if (scenario && await no.isVisible()) {
        const message = await page.locator(".x-message-box:visible").innerText()
        if (!/сохранить.+(?:изменени|пакет)/isu.test(message)) throw Error("Unexpected sign-out dialog")
        await no.click()
      }
      await login.waitFor({ timeout: 12_000 })
    }
  } catch {
    error ??= "Studio sign-out was not confirmed"
  } finally {
    await browser?.close()
  }
}
process.stdout.write(JSON.stringify({ result, error, folderCreation }))
process.exitCode = error ? 2 : 0

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString("utf8")
}

// The active Studio Grid owns this native FileStore. Subscribe before the UI's
// Refresh gesture and accept only the completion of a load started for it.
function watchFileStore(element, path) {
  const panel = globalThis.Ext?.getCmp?.(element.id)
  const application = globalThis.bg?.app?.Application?.FInstance
  const getForm = () => application?.FMainForm?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController
  const form = getForm()
  const sender = form?.FFileSenderManager
  const store = panel?.getStore?.()
  const bound = () => form?.constructor?.name === "FileStorageForm" && getForm() === form &&
    sender?.CurrentDirectory === path + "/" && element.isConnected && form.FView?.el?.dom?.contains(element) &&
    panel?.el?.dom === element && panel.getStore() === store && store?.$className === "bg.filedialog.FileStore"
  if (!bound()) throw Error("STUDIO_FILE_STORE_UNBOUND")
  const observer = { store, bound, armed: false, started: false, loaded: null }
  const begin = () => { if (observer.armed) observer.started = true }
  const settle = (_store, _records, successful) => {
    if (observer.started) observer.loaded = successful === true
  }
  store.on("beforeload", begin)
  store.on("load", settle)
  observer.detach = () => {
    store.un("beforeload", begin)
    store.un("load", settle)
  }
  return observer
}
