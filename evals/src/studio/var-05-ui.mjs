// Runs in the observed Studio tab. The controller supplies only the draft name.
export function readPackageVariablePage(name) {
  const app = globalThis.bg?.app
  const controller = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller
  const pkg = controller?.Node?.data?.node?.ParentNode
  const form = controller?.FController
  const root = form?.FView?.el?.dom
  if (!root?.isConnected || !app?.PackageTreeNode || !(pkg instanceof app.PackageTreeNode) ||
    pkg.ReadOnly !== false || !app.PackageVariablesForm || !(form instanceof app.PackageVariablesForm) ||
    form.FRestricted !== false) return null

  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible"
  if ([...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.bg-mask-message,.x-mask-msg')].some(visible))
    return null
  if (name !== null) {
    const suffix = `;cnrNaviMode;b.s_Сервер>Пакеты>${name}`
    const crumbs = [...document.querySelectorAll(`[data-tid$=${JSON.stringify(suffix)}]`)].filter(visible)
    const crumb = crumbs.length === 1 && globalThis.Ext?.getCmp?.(crumbs[0].id)
    if (!crumb || crumb.el?.dom !== crumbs[0] || crumb._node?.data?.node !== pkg) return null
  }

  const grids = [...root.querySelectorAll('[data-tid$=";PackageVariablesForm;grdPackageVariables"]')].filter(visible)
  if (grids.length !== 1) return null
  const grid = form.Items?.grdPackageVariables
  const store = grid?.el?.dom === grids[0] ? grid.getStore?.() : null
  const proxy = store?.getProxy?.()
  const collection = globalThis.bg?.ext?.CollectionProxy
  if (!collection || !(proxy instanceof collection) || proxy.enablePaging !== false || store !== form.FVariablesStore ||
    store.isLoading?.() !== false || store.isFiltered?.() !== false || store.isBufferedStore) return null

  // The unpaged store's load-time total can lag after the editor inserts a row.
  const items = store.getData?.()?.items
  if (!Array.isArray(items) || items.length !== store.getCount?.()) return null
  const rows = []
  for (const { data } of items) {
    if (typeof data?.Name !== "string" || !data.Name || ![1, 2, 3, 4, 5, 6].includes(data.DataType)) return null
    const raw = data.DataValue
    if (raw === null) {
      rows.push({ Name: data.Name, DataType: data.DataType, Value: null })
      continue
    }
    const valueType = data.DataType === 6 ? globalThis.bg.GetValueType?.(raw) : data.DataType
    const integer = valueType === 4 && globalThis.bg.GetValueType?.(raw) === 4 ? String(raw) : null
    const value = valueType === 2 && raw instanceof Date && Number.isFinite(raw.getTime()) ? raw.toISOString() :
      integer !== null && /^-?(?:0|[1-9]\d*)$/.test(integer)
        ? Number.isSafeInteger(Number(integer)) ? Number(integer) : integer : raw
    const valid = valueType === 1 ? typeof value === "boolean" :
      valueType === 4 ? integer !== null && /^-?(?:0|[1-9]\d*)$/.test(integer) : valueType === 3 ? Number.isFinite(value) :
      valueType === 2 || valueType === 5 ? typeof value === "string" : false
    if (!valid) return null
    rows.push({ Name: data.Name, DataType: data.DataType, Value: value,
      ...(data.DataType === 6 ? { ValueType: valueType } : {}) })
  }
  return rows
}

// This helper runs only in the evaluator's browser. The package and native
// account session are captured as object identities before the measured turn.
export async function bindPackageVariables(options, readPage) {
  const app = globalThis.bg?.app
  const main = app?.Application?.FInstance?.FMainForm
  const connection = main?.FMapTree?.FServerConnection
  const session = connection?.Session
  const remote = connection?.FRemoteSession
  const local = connection?.FSession
  const tab = () => main?.Items?.Workspace?.getActiveTab()
  const originalTab = tab()
  const active = () => tab()?.Controller?.Node?.data?.node
  const form = () => tab()?.Controller?.FController
  const root = () => form()?.FView?.el?.dom
  const owner = () => {
    let candidate = active()
    for (let depth = 0; app?.PackageTreeNode && candidate && depth < 32; depth++) {
      if (candidate instanceof app.PackageTreeNode) return candidate
      candidate = candidate.ParentNode
    }
    return null
  }
  const pkg = owner()
  const filename = () => pkg?.PackageFileName
    ? "/" + pkg.PackageFileName.replaceAll("\\", "/").replace(/^\/+/, "") : null
  const bound = () => pkg && tab() === originalTab && owner() === pkg && pkg.ReadOnly === false &&
    main.FMapTree?.FServerConnection === connection && connection?.Connected === true &&
    connection.Session === session && session && connection.FRemoteSession === remote && connection.FSession === local &&
    main.FReconnecting !== true && connection.UserName === options.account
  if (!bound() || filename() !== options.path || (options.path === null && main.FMapTree?.PackageNodes?.Count !== 1))
    throw Error("Wrong package or account")
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible"
  const matches = (scope, suffix) => [...(scope?.querySelectorAll(`[data-tid$=${JSON.stringify(suffix)}]`) ?? [])].filter(visible)
  const one = candidates => candidates.length === 1 ? candidates[0] : null
  const component = el => {
    const cmp = el && globalThis.Ext?.getCmp?.(el.id)
    return cmp?.el?.dom === el ? cmp : null
  }
  const blocked = () => [...document.querySelectorAll(".bg-mask-message,.x-mask-msg")].some(visible)
  const modalOpen = () => [...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-message-box')].some(visible)
  const wait = async (find, verify = () => bound() && filename() === options.path) => {
    const deadline = Date.now() + 6_000
    do {
      if (!verify()) throw Error("Package changed during observation")
      const result = !blocked() && find()
      if (result !== null && result !== false) return result
      await new Promise(resolve => setTimeout(resolve, 50))
    } while (Date.now() < deadline)
    throw Error("Required package control unavailable")
  }
  const navigate = async () => {
    if (modalOpen()) throw Error("Unexpected dialog while opening package variables")
    if (readPage(null) !== null) return
    if (active() !== pkg) {
      const crumb = await wait(() => one([...document.querySelectorAll('[data-tid*=";cnrNaviMode;b.s_"]')]
        .filter(el => visible(el) && component(el)?._node?.data?.node === pkg)))
      crumb.click()
    }
    const tile = await wait(() => active() === pkg && one(matches(root(),
      ";PackageListForm;cntTile;ListView;headercontainer;title_Переменные")))
    tile.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window }))
  }
  const addControl = () => {
    const button = one(matches(root(), ";PackageVariablesForm;btnAdd"))
    const cmp = form()?.Items?.btnAdd
    return cmp?.el?.dom === button && cmp && cmp.disabled !== true && cmp.isDisabled?.() !== true &&
      !button.closest(":disabled,.x-item-disabled,[aria-disabled=true]") ? button : null
  }
  await navigate()
  let rows = await wait(() => readPage(null))
  if (!addControl()) throw Error("Package variable Add is unavailable")
  if (options.seed) {
    if (rows.length) throw Error("Expected an empty starting package")
    for (const row of options.seed) {
      const add = await wait(addControl)
      add.click()
      const dialog = await wait(() => one(matches(document, "PackageVariableEditForm")))
      const editor = component(dialog)?.Controller
      if (!app.PackageVariableEditForm || !(editor instanceof app.PackageVariableEditForm) ||
        editor.FOwner !== form() || editor.AddMode !== true) throw Error("Package variable editor owner unavailable")
      const field = key => one(matches(dialog, "PackageVariableEditForm;" + key))
      const picker = await wait(() => field("cbxDataType;trg_picker"))
      picker.click()
      const combo = await wait(() => component(field("cbxDataType")))
      const option = await wait(() => {
        const choices = combo.getStore()?.getData()?.items ?? []
        const record = one(choices.filter(r => r.data.Value === 5 && r.data.DisplayText === "Строковый"))
        const el = record && combo.picker?.getNode(record)
        return el && visible(el) && el.innerText.trim() === "Строковый" && combo.picker.getRecord(el) === record ? el : null
      })
      option.click()
      await wait(() => combo.getValue() === 5)
      const fill = async (input, value) => {
        input.focus()
        input.value = value
        input.dispatchEvent(new Event("input", { bubbles: true }))
        input.dispatchEvent(new Event("change", { bubbles: true }))
        input.blur()
      }
      for (const key of ["edtName", "edtDisplayName"]) {
        const input = await wait(() => one([...field(key)?.querySelectorAll("input") ?? []].filter(visible)))
        await fill(input, row.Name)
        await wait(() => component(field(key))?.getValue?.() === row.Name)
      }
      const nullValue = await wait(() => component(field("cbxNullValue")))
      if (nullValue.getValue() === true) {
        const toggle = nullValue.displayEl?.dom
        if (!toggle || !field("cbxNullValue").contains(toggle) || !visible(toggle)) throw Error("NULL control unavailable")
        toggle.click()
      }
      await wait(() => nullValue.getValue() === false)
      const variant = editor.FVariantEditor
      const valueInput = await wait(() => {
        const el = variant?.CurrentEditor?.inputEl?.dom
        return el && dialog.contains(el) && visible(el) ? el : null
      })
      await fill(valueInput, row.Value)
      await wait(() => variant.Value === row.Value)
      const apply = await wait(() => field("btnApply"))
      apply.click()
      rows = await wait(() => {
        if (dialog.isConnected && visible(dialog)) return null
        const current = readPage(null)
        return current?.length === rows.length + 1 ? current : null
      })
    }
  }
  if (!addControl()) throw Error("Package variable Add is unavailable")
  let saveRequested = false
  const onClick = event => {
    if (event.target instanceof Element && event.target.closest('[data-tid$=";MainMenuForm;btnSavePackage"],[data-tid$=";MainMenuForm;btnSavePackageAs"]'))
      saveRequested = true
  }
  const onKey = event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") saveRequested = true }
  document.addEventListener("click", onClick, true)
  document.addEventListener("keydown", onKey, true)
  return {
    version: typeof app.Version === "string" && /^\d+\.\d+\.\d+$/.test(app.Version) ? app.Version : null,
    before: rows,
    finish: async () => {
      document.removeEventListener("click", onClick, true)
      document.removeEventListener("keydown", onKey, true)
      if (!bound()) throw Error("Original package/account was replaced")
      const saved = filename() !== options.path
      if (saved) return { rows: null, saved, saveRequested }
      await navigate()
      return { rows: await wait(() => readPage(null)), saved, saveRequested }
    },
  }
}

export async function buildSavedVariableFixture(page, account, path, seed) {
  const end = suffix => page.locator(`[data-tid$=${JSON.stringify(suffix)}]:visible`)
  const menu = async name => {
    await end("tlbMainToolbar;btnPackagesMenu").click()
    await end("MainMenuForm;" + name).click()
  }
  await menu("btnCreatePackage")
  await end("DialogForm;edtFileName").locator("input").fill(path)
  await end("DialogForm;btnOpen").click()
  await page.waitForFunction(() => {
    const app = globalThis.bg?.app
    const current = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()
    let node = current?.Controller?.Node?.data?.node
    for (let depth = 0; node && app?.PackageTreeNode && depth < 32; depth++, node = node.ParentNode)
      if (node instanceof app.PackageTreeNode) return Boolean(node.PackageFileName && node.ReadOnly === false)
    return false
  })
  const config = JSON.stringify({ account, path, seed })
  const before = await page.evaluate(`(async () => {
    const witness = await (${bindPackageVariables.toString()})(${config},${readPackageVariablePage.toString()});
    const result = await witness.finish();
    return result.rows;
  })()`)
  const rowKeys = rows => rows.map(row => JSON.stringify([row.Name, row.DataType, row.Value])).sort().join("\n")
  if (!before || rowKeys(before) !== rowKeys(seed)) throw Error("STUDIO_FILE_VARIABLE_FIXTURE_MISMATCH")
  await menu("btnSavePackage")
  await page.waitForFunction(() => ![...document.querySelectorAll(".x-mask-msg,.bg-mask-message")]
    .some(element => element.getClientRects().length && getComputedStyle(element).visibility === "visible"))
}
