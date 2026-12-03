import { readFile } from "node:fs/promises"
import { basename } from "node:path"
import { extractPackageBytes } from "./extract-bytes"
import { child, items, withSavedPackage } from "../../../loginom-runtime/client/lib/saved-package-reader.mjs"

export { extractPackageBytes, extractPackageVariables, type PackageStructure } from "./extract-bytes"

export async function extractPackage(path: string) {
  return extractPackageBytes(basename(path), await readFile(path))
}

const guidOf = (value?: string | null) => value && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)
  ? value.toLowerCase() : undefined

type ReferenceNode = { guid: string; label: string; globalID?: string; outputGuids: string[]; targetGuid?: string }

export function extractPackageReferences(bytes: Uint8Array, signal: AbortSignal) {
  return withSavedPackage(bytes, 32 * 1024 * 1024, async ({ xml, units, has }) => {
    const guid = guidOf((await xml("PackageInfo.xml"))?.getAttribute("Guid"))
    const references = await xml("References.xml")
    if (!guid || (!references && has("References.bin")) || (!has("PackageIndex.xml") && has("PackageIndex.bin")))
      throw Error("PACKAGE_DOCS_REFERENCES_UNAVAILABLE")
    const dependencies = items(references).map((item) => ({
      guid: guidOf(child(item, "Name")?.getAttribute("Guid")),
      hint: item.getAttribute("HintPath"),
    }))
    const nodes: ReferenceNode[] = []
    for (const base of await units()) {
      const root = child(await xml(base + "/Unit.xml"), "WorkFlow")
      if (!root) throw Error("PACKAGE_DOCS_UNIT_MISSING")
      const pending = [root]
      for (const workflow of pending) {
        signal.throwIfAborted()
        for (const node of [...items(child(workflow, "Nodes")), ...items(child(workflow, "ServiceNodes"))]) {
          const engine = child(child(node, "Component"), "Engine")
          const nested = child(child(engine, "ModelUnit"), "WorkFlow")
          if (nested) pending.push(nested)
          const guid = guidOf(node.getAttribute("Guid"))
          if (!guid) continue
          const type = engine?.getAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "type")
          const targetGuid = type === "TBGReferenceNodeComponentEngine" ? guidOf(engine?.getAttribute("GlobalNodeID")) : undefined
          const outputGuids = items(child(node, "OutputPorts")).flatMap((port) => {
            const guid = guidOf(port.getAttribute("Guid"))
            return guid ? [guid] : []
          })
          nodes.push({ guid, targetGuid, outputGuids, globalID: guidOf(node.getAttribute("GlobalNodeID")),
            label: node.getAttribute("DisplayName") || node.getAttribute("Name") || guid })
        }
      }
    }
    return { guid, dependencies, nodes }
  }, "PACKAGE_DOCS_XML_LIMIT", signal)
}
