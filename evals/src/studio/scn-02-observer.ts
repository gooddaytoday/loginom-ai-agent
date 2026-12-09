import { writeFile } from "node:fs/promises"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { gunzipSync } from "node:zlib"
import type { GraphObservation } from "./scn-02"
import { readRenameGraph } from "./scn-05-ui.mjs"

export type WindowObservation = {
  baseline: GraphObservation | null
  graph: GraphObservation | null
  wizardOpened: boolean
  nodeActivity: boolean
}

export function readWindowObservation(title: string, nonce: string): WindowObservation | null {
  const prefix = `SCN02-${nonce}:`
  if (!title.startsWith(prefix)) return null
  const payload = title.slice(prefix.length).split(" ")[0]!
  if (!/^[\w+/=]+$/u.test(payload) || payload.length > 32_000) return null
  try {
    const value = JSON.parse(gunzipSync(Buffer.from(payload, "base64"), { maxOutputLength: 32_000 }).toString("utf8"))
    const graph = (item: unknown) => item === null || (typeof item === "object" && item !== null &&
      "nodes" in item && Array.isArray(item.nodes) && "links" in item && Array.isArray(item.links) &&
      "ports" in item && Array.isArray(item.ports))
    if (typeof value?.wizardOpened !== "boolean" || typeof value.nodeActivity !== "boolean" ||
      !graph(value.baseline) || !graph(value.graph)) return null
    return value
  } catch {
    return null
  }
}

export async function openStudioDisplay(directory: string) {
  const auth = path.join(directory, "studio-display.xauth")
  // FamilyWild plus an empty display number authorizes this cookie on the chosen private server.
  const length = (size: number) => Buffer.from([size >> 8, size & 255])
  const field = (value: Buffer) => Buffer.concat([length(value.length), value])
  await writeFile(auth, Buffer.concat([length(0xffff), length(0), length(0),
    field(Buffer.from("MIT-MAGIC-COOKIE-1")), field(randomBytes(16))]), { mode: 0o600, flag: "wx" })
  const xvfb = Bun.spawn(["Xvfb", "-displayfd", "1", "-nolisten", "tcp", "-screen", "0", "1440x1050x24",
    "-auth", auth], { stdout: "pipe", stderr: "ignore" })
  const close = async () => {
    if (xvfb.exitCode === null) xvfb.kill()
    await xvfb.exited
  }
  try {
    const timer = AbortSignal.timeout(10_000)
    const reader = xvfb.stdout.getReader()
    const { value } = await Promise.race([reader.read(), new Promise<never>((_, reject) => {
      timer.addEventListener("abort", () => reject(Error("Studio observer: Xvfb did not start")), { once: true })
    })])
    const number = Buffer.from(value ?? []).toString().trim()
    if (!/^\d{1,5}$/u.test(number)) throw Error("Studio observer: Xvfb did not give an owned display")
    reader.releaseLock()
    const environment = { PATH: process.env.PATH ?? "/usr/bin:/bin", DISPLAY: `:${number}`, XAUTHORITY: auth }
    const x = async (...args: string[]) => {
      const proc = Bun.spawn(["xdotool", ...args], { env: environment, stdout: "pipe", stderr: "ignore",
        signal: AbortSignal.timeout(5_000) })
      const [code, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
      if (code !== 0) return null
      return output.trim()
    }
    if (!await x("getdisplaygeometry")) throw Error("Studio observer: private display authorization failed")
    return { number, auth, x, close }
  } catch (error) {
    await close()
    throw error
  }
}

type Display = Awaited<ReturnType<typeof openStudioDisplay>>

export async function beginStudioObservation(display: Display, watchRename = false) {
  let windows: string[] = []
  for (let retry = 0; retry < 20 && windows.length === 0; retry++) {
    windows = (await display.x("search", "--onlyvisible", "--class", "chrom") ?? "").split("\n").filter(Boolean)
    if (!windows.length) await Bun.sleep(200)
  }
  if (windows.length !== 1 || !/^\d+$/u.test(windows[0]!)) throw Error("Studio observer: expected one Chrome window")
  const window = windows[0]!
  const nonce = randomBytes(16).toString("hex")
  const key = `__studioObservation_${nonce}`
  const expression = async (js: string, stage: "start" | "finish") => {
    const clipboard = Bun.spawn(["python3", "-c", `
import sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib, Gtk
clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
clipboard.set_text(sys.stdin.read(), -1)
print("ready", flush=True)
GLib.timeout_add_seconds(8, Gtk.main_quit)
Gtk.main()
`], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", DISPLAY: ":" + display.number, XAUTHORITY: display.auth },
      stdin: new Blob([js]), stdout: "pipe", stderr: "ignore" })
    try {
      const reading = clipboard.stdout.getReader()
      const { value } = await reading.read()
      reading.releaseLock()
      if (Buffer.from(value ?? []).toString().trim() !== "ready" ||
        await display.x("windowfocus", window) === null ||
        await display.x("key", "--clearmodifiers", "ctrl+l") === null ||
        await display.x("type", "--clearmodifiers", "--delay", "1", "javascript:") === null ||
        await display.x("key", "--clearmodifiers", "ctrl+v", "Return") === null)
        throw Error("Studio observer: private browser interaction failed")
      for (let retry = 0; retry < 50; retry++) {
        const result = readWindowObservation(await display.x("getwindowname", window) ?? "", nonce + "-" + stage)
        if (result) return result
        await Bun.sleep(100)
      }
      throw Error("Studio observer: browser did not publish its observation")
    } finally {
      if (clipboard.exitCode === null) clipboard.kill()
      await clipboard.exited
    }
  }
  const compact = (value: string) => value.replace(/\s*\n\s*/gu, " ")
  const reader = watchRename ? readRenameGraph.toString() : "null"
  const initial = await expression(compact(`void (${observeStudioGraph.toString()})(${JSON.stringify(key)},${JSON.stringify(nonce)},${reader})`), "start")
  if (!initial.baseline || initial.wizardOpened) throw Error("Studio observer: fixture is not the active graph")
  return {
    baseline: initial.baseline,
    finish: () => expression(`void window[${JSON.stringify(key)}]?.()`, "finish"),
  }
}

// Runs in Chrome's active tab. The controller supplies only an opaque observation key.
// All fixture assertions run outside Chrome.
function observeStudioGraph(key: string, nonce: string, readRename: typeof readRenameGraph | null) {
  const page = globalThis as any
  const app = page.bg?.app
  const active = () => app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()
  const original = active()
  const diagramOf = () => original?.Controller?.FController?.FDiagram
  const isEditable = () => {
    let owner = original?.Controller?.Node?.data?.node
    for (let steps = 0; owner && steps < 32 && (!app.PackageTreeNode || !(owner instanceof app.PackageTreeNode)); steps++)
      owner = owner.ParentNode
    return owner?.ReadOnly === false
  }
  const read = (): GraphObservation | null => {
    if (readRename) {
      const model = original?.Controller?.FController
      if (!model) return null
      const rename = readRename(model, active() === original)
      if (!rename) return null
      const { nodes, links } = rename
      return { nodes, links: links.map(link => link.id), ports: [], rename, editable: isEditable() }
    }
    const diagram = diagramOf()
    const graph = diagram?.FmxGraph
    const nodes = diagram?.FNodes?.FCollection
    const links = diagram?.FLinks?.FCollection
    if (!graph || !Array.isArray(nodes) || !Array.isArray(links) || !(original?.Controller?.FController instanceof app.ModelForm)) return null
    const tid = (cell: any) => graph.view.getState(cell)?.shape?.node?.getAttribute("data-tid")?.split(";Graph;").at(-1)
    const nativePorts = nodes.flatMap(node => (node.FPorts ?? []).flatMap((group: any) => group.FCollection ?? [])
      .map((port: any) => ({ node: node.FGuid, id: port.FGuid, tid: port.FCell?.visible ? tid(port.FCell) ?? null : null })))
    const snapshot = {
      nodes: nodes.map(node => ({ id: node.FGuid, label: node.FLabel.FRawValue, state: node.FState })),
      links: links.map(link => tid(link.FCell)),
      ports: nativePorts.flatMap(port => port.tid ? [port.tid] : []),
      nativePorts,
      editable: isEditable(),
    }
    return snapshot.links.some(link => !link) ? null : snapshot
  }
  const baseline = read()
  const originalTitle = page.document.title
  const initial = new Map(baseline?.nodes.map(node => [node.id, node.state]))
  let graph = baseline
  let wizardOpened = false
  let nodeActivity = false
  let didSwitch = false
  const sample = () => {
    if (active() !== original) didSwitch = true
    graph = (!readRename && didSwitch ? null : read()) ?? graph
    nodeActivity ||= graph?.nodes.some(node => initial.has(node.id) && node.state !== initial.get(node.id)) === true
    wizardOpened ||= [...page.document.querySelectorAll('[data-tid$=";WizrdMCF"],[data-tid$=";WizrdMCF;btnClose"]')]
      .some(element => element.getClientRects().length && page.getComputedStyle(element).visibility !== "hidden")
  }
  const publish = async (stage: string) => {
    const final = !readRename && didSwitch ? null : read()
    const text = JSON.stringify({ baseline, graph: final ?? (!readRename && wizardOpened ? graph : null), wizardOpened, nodeActivity })
    // Chrome limits X11 title length. Keep both native graph snapshots in one compressed message.
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer())
    const payload = page.btoa(String.fromCharCode(...compressed))
    page.document.title = "SCN02-" + nonce + "-" + stage + ":" + payload
    page.setTimeout(() => {
      if (page.document.title.startsWith("SCN02-" + nonce + "-" + stage + ":")) page.document.title = originalTitle
    }, 10_000)
  }
  sample()
  const observer = new page.MutationObserver(sample)
  observer.observe(page.document.body, { childList: true, subtree: true, attributes: true })
  const interval = page.setInterval(sample, 60)
  page[key] = () => {
    observer.disconnect()
    page.clearInterval(interval)
    sample()
    delete page[key]
    publish("finish")
  }
  publish("start")
}
