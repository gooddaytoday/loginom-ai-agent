import { readFilterBrowser } from "../../../packages/loginom-runtime/client/lib/filter-context.mjs"
import { readSortingBrowser } from "../../../packages/loginom-runtime/client/lib/sorting-context.mjs"
import { readBooleanBindingBrowser } from "../../../packages/loginom-runtime/client/lib/variable-binding-readback.mjs"

const readers = `(${readFilterBrowser}),prefix => (${readSortingBrowser})(prefix,(${readBooleanBindingBrowser}))`

export function readCloneFixture(page) {
  return page.evaluate(`(${readCloneStudio})(${readers})`)
}

export function cloneObservationExpression(key, nonce) {
  return `void (${observeCloneStudio})(${JSON.stringify(key)},${JSON.stringify(nonce)},(${readCloneStudio}),${readers})`
}

async function observeCloneStudio(key, nonce, read, readFilter, readSorting) {
  const title = document.title
  const getOwner = () => globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace
    ?.getActiveTab()?.Controller?.Node?.data?.node
  const owner = getOwner()
  const publish = async stage => {
    const graph = owner && owner === getOwner() ? await read(readFilter, readSorting).catch(() => null) : null
    const text = JSON.stringify({ baseline: stage === "start" ? graph : null,
      graph: stage === "finish" ? graph : null, wizardOpened: false, nodeActivity: false })
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer())
    const prefix = "SCN02-" + nonce + "-" + stage + ":"
    document.title = prefix + btoa(String.fromCharCode(...compressed))
    setTimeout(() => { if (document.title.startsWith(prefix)) document.title = title }, 10000)
  }
  globalThis[key] = () => { delete globalThis[key]; return publish("finish") }
  await publish("start")
}

// Runs in the visible Studio tab. The only gestures are open settings and close
// the same wizard without applying. Port and link identities come from the canvas.
async function readCloneStudio(readFilter, readSorting) {
  const app = globalThis.bg?.app
  const active = () => app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller
  const owner = active()?.Node?.data?.node
  const packageNode = initial => {
    let node = initial
    for (let steps = 0; node && steps < 32; steps++, node = node.ParentNode)
      if (app.PackageTreeNode && node instanceof app.PackageTreeNode) return node
    return null
  }
  const pkg = owner && packageNode(owner)
  const quiet = () => ![...document.querySelectorAll(".x-mask-msg,.bg-mask-message,.x-message-box")]
    .some(element => element.checkVisibility({ checkVisibilityCSS: true }))
  const visible = (root, tid) => {
    const matches = [...root.querySelectorAll("[data-tid=" + JSON.stringify(tid) + "]")]
      .filter(el => el.checkVisibility({ checkVisibilityCSS: true }))
    return matches.length === 1 ? matches[0] : null
  }
  const wait = async predicate => {
    const deadline = performance.now() + 5000
    do {
      const current = predicate()
      if (current) return current
      await new Promise(resolve => setTimeout(resolve, 50))
    } while (performance.now() < deadline)
    throw Error("Studio did not settle on the requested graph or wizard")
  }
  const canvas = () => {
    const controller = active()
    const model = controller?.FController
    if (!app?.ModelForm || !(model instanceof app.ModelForm) ||
      !owner || controller.Node?.data?.node !== owner || pkg?.ReadOnly !== false || !quiet()) return null
    const diagram = model.FDiagram
    const graph = diagram?.FmxGraph
    const rawNodes = diagram?.FNodes?.FCollection
    const rawLinks = diagram?.FLinks?.FCollection
    if (!graph?.container?.checkVisibility() || !Array.isArray(rawNodes) || !Array.isArray(rawLinks)) return null
    const tid = cell => graph.view.getState(cell)?.shape?.node?.getAttribute("data-tid")
    const nodes = rawNodes.map(node => {
      const ports = (node.FPorts ?? []).flatMap(group => group.FCollection ?? [])
        .filter(port => port.FSubType !== 10)
      if (ports.some(port => !port.FGuid || port.parent !== node)) throw Error("Unreadable native ports")
      const portsById = Object.fromEntries(ports.map(port => [
        port.FGuid, tid(port.FCell)?.split(";").at(-1) ?? [port.FType, port.FSubType, port.FPortIndex].join("/"),
      ]))
      if (Object.keys(portsById).length !== ports.length) throw Error("Ambiguous native ports")
      return { id: node.FGuid, label: node.FLabel.FRawValue, kind: node.FIconCls?.replace(/^bg-vendor-icon-/u, ""), ports: portsById }
    })
    const links = rawLinks.map(link => ({
      id: link.FGuid, source: link.FSourcePort?.parent?.FGuid, output: link.FSourcePort?.FGuid,
      target: link.FTargetPort?.parent?.FGuid, input: link.FTargetPort?.FGuid,
    }))
    return { graph, rawNodes, tid, nodes, links }
  }
  const readWizard = (nodeId, prefix, nodeData, kind) => {
    const controller = active()
    const nativeWizard = controller?.FController
    const tree = controller?.Node?.data?.node
    const nodeTree = tree?.ParentNode
    if (!quiet() || !app.WizardTreeNode || !(tree instanceof app.WizardTreeNode) ||
      !app.ModelNodeTreeNode || !(nodeTree instanceof app.ModelNodeTreeNode) ||
      nodeTree.ParentNode !== owner || nodeTree.FGuid !== nodeId || nodeTree.FModelNode !== nodeData ||
      nativeWizard?.constructor?.name !== "WizardModelComponentForm" || nativeWizard.FModelNode !== nodeData) return null
    const root = visible(document, prefix + ";WizrdMCF")
    if (!root || nativeWizard.FView?.el?.dom !== root) return null
    const read = kind === "filterdata" ? readFilter(prefix) : readSorting(prefix)
    if (!read.verified || !read.inventory_complete || read.editor || read.dialogs?.length) return null
    const close = visible(root, prefix + ";WizrdMCF;btnClose")
    const settings = kind === "filterdata"
      ? read.rows.map(({ record_id, index, cells, ...row }) => row)
      : [read.keys.map(({ record_id, ...row }) => row), read.options]
    return close && { close, settings }
  }
  const click = element => {
    const { x, y, width, height } = element.getBoundingClientRect()
    const options = { bubbles: true, cancelable: true, view: window, button: 0,
      clientX: x + width / 2, clientY: y + height / 2 }
    for (const type of ["mousedown", "mouseup", "click"]) element.dispatchEvent(new MouseEvent(type, options))
  }
  const initial = await wait(canvas)
  const filterSettings = new Map()
  for (const node of initial.nodes.filter(node => ["filterdata", "sorting"].includes(node.kind))) {
    const current = await wait(canvas)
    const native = current.rawNodes.find(item => item.FGuid === node.id)
    const tid = native && current.tid(native.FCell)
    const prefix = tid?.split(";Graph;")[0]
    if (!prefix || !native.data) throw Error("Node settings control was not identified")
    if (!visible(current.graph.container, tid + ";Setting")) {
      const body = visible(current.graph.container, tid)
      if (!body) throw Error("Node body was not identified")
      click(body)
    }
    const gear = await wait(() => visible(current.graph.container, tid + ";Setting"))
    click(gear)
    const setting = await wait(() => readWizard(node.id, prefix, native.data, node.kind))
    filterSettings.set(node.id, setting.settings)
    click(setting.close)
    await wait(canvas)
  }
  const final = await wait(canvas)
  if (JSON.stringify([initial.nodes, initial.links]) !== JSON.stringify([final.nodes, final.links]))
    throw Error("Graph changed during settings readback")
  return {
    nodes: [], ports: [], links: [], editable: true,
    clone: { nodes: final.nodes.map(node => filterSettings.has(node.id) ? { ...node, settings: filterSettings.get(node.id) } : node),
      links: final.links },
  }
}
