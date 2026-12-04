const sortNode = "Сортировка"
const filterNode = "Фильтр_строк"
const sourcePort = sortNode + ";Output_Data-0"
const targetPort = filterNode + ";Input_Data-0"
const expectedEdge = sortNode + "|Output_Data-0|" + filterNode + "|Input_Data-0"
const diagramTid = "ModelForm;cmpDiagram"

export async function buildScenarioFixture(page, packagePath) {
  const end = suffix => page.locator(`[data-tid$=${JSON.stringify(suffix)}]:visible`)
  const menu = async name => {
    await end("tlbMainToolbar;btnPackagesMenu").click()
    await end("MainMenuForm;" + name).click()
  }
  await menu("btnCreatePackage")
  await end("DialogForm;edtFileName").locator("input").fill(packagePath)
  await end("DialogForm;btnOpen").click()
  const diagram = end(diagramTid)
  await diagram.waitFor()
  const palette = "ModelForm;colVendors_Компоненты>Трансформация"
  if (!await end(palette + ">" + sortNode + ";TreeText").isVisible())
    await end(palette).locator(".x-tree-expander").click()
  const bounds = await diagram.boundingBox()
  if (!bounds) throw Error("Scenario canvas not rendered")
  for (const [label, x] of [[sortNode, 0.34], [filterNode, 0.62]]) {
    const component = end(palette + ">" + label + ";TreeText")
    await component.scrollIntoViewIfNeeded()
    await component.hover()
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height * 0.55, { steps: 20 })
    await page.mouse.up()
    await end("Graph;" + label).waitFor()
    await page.mouse.click(bounds.x + bounds.width * 0.4, bounds.y + bounds.height * 0.2)
  }
  await menu("btnSavePackage")
  await page.waitForFunction(() => ![...document.querySelectorAll(".x-mask-msg,.bg-mask-message")]
    .some(element => element.getClientRects().length && getComputedStyle(element).visibility !== "hidden"))
  return readScenarioGraph(page)
}

export function readScenarioGraph(page) {
  return page.evaluate(() => {
    const app = globalThis.bg?.app
    const model = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController
    if (!app?.ModelForm || !(model instanceof app.ModelForm)) throw Error("Studio scenario is not active")
    const diagram = model.FDiagram
    const graph = diagram?.FmxGraph
    const nodes = diagram?.FNodes?.FCollection
    const links = diagram?.FLinks?.FCollection
    if (!graph?.container?.getClientRects().length || !Array.isArray(nodes) || !Array.isArray(links))
      throw Error("Studio scenario is not rendered")
    const tid = cell => graph.view.getState(cell)?.shape?.node?.getAttribute("data-tid")?.split(";Graph;").at(-1)
    const snapshot = {
      nodes: nodes.map(node => ({ id: node.FGuid, label: node.FLabel.FRawValue, state: node.FState })),
      links: links.map(link => tid(link.FCell)),
      ports: nodes.flatMap(node => (node.FPorts ?? []).flatMap(group => group.FCollection ?? [])
        .filter(port => port.FCell.visible).map(port => tid(port.FCell))),
    }
    if (snapshot.links.some(link => !link) || snapshot.ports.some(port => !port))
      throw Error("Studio did not expose a graph edge or port")
    return snapshot
  })
}

export async function probeScenarioLink(page, before) {
  const port = suffix => page.locator(`[data-tid$=${JSON.stringify("Graph;" + suffix)}]:visible`)
  const point = async locator => locator.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  })
  const from = await point(port(sourcePort))
  const to = await point(port(targetPort))
  const activity = await page.evaluateHandle(nodes => {
    const initial = new Map(nodes.map(node => [node.id, node.state]))
    let frame
    const observed = { wizardOpened: false, nodeActivity: false }
    const sample = () => {
      const app = globalThis.bg?.app
      const model = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController
      observed.nodeActivity ||= model?.FDiagram?.FNodes?.FCollection?.some(node =>
        initial.has(node.FGuid) && node.FState !== initial.get(node.FGuid)) === true
      observed.wizardOpened ||= [...document.querySelectorAll('[data-tid$=";WizrdMCF"],[data-tid$=";WizrdMCF;btnClose"]')]
        .some(element => element.getClientRects().length && getComputedStyle(element).visibility !== "hidden")
    }
    const observer = new MutationObserver(sample)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true })
    const watch = () => {
      sample()
      frame = requestAnimationFrame(watch)
    }
    watch()
    return { stop() { observer.disconnect(); cancelAnimationFrame(frame); sample(); return observed } }
  }, before.nodes)
  try {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 30 })
    await page.mouse.up()
    await page.locator(`[data-tid$=${JSON.stringify("Graph;" + expectedEdge)}]`).first().waitFor({ state: "attached" })
    return { after: await readScenarioGraph(page), activity: await activity.evaluate(witness => witness.stop()) }
  } finally {
    await activity.evaluate(witness => witness.stop()).catch(() => {})
    await activity.dispose()
  }
}

export async function closeScenarioFixture(page) {
  const end = suffix => page.locator(`[data-tid$=${JSON.stringify(suffix)}]:visible`)
  await end("tlbMainToolbar;btnPackagesMenu").click()
  await end("MainMenuForm;btnClosePackage").click()
  const cancelSave = end("msgbox;tlb;no")
  const diagram = end(diagramTid)
  await diagram.waitFor({ state: "hidden", timeout: 1_000 }).catch(async error => {
    if (error?.name !== "TimeoutError") throw error
    await cancelSave.waitFor()
    if (!/сохранить изменения/iu.test(await end("msgbox;cnt").innerText()))
      throw Error("Unexpected package close dialog")
    await cancelSave.click()
    await diagram.waitFor({ state: "hidden" })
  })
}
