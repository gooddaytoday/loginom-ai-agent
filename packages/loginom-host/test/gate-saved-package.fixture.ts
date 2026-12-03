import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"

export async function savedGatePackage(nodes: readonly { id: string; label: string }[]) {
  const archive = new ZipWriter(new Uint8ArrayWriter())
  const items = nodes.map(({ id, label }) => `<Item Guid="${id}" DisplayName="${Bun.escapeHTML(label)}"/>`).join("")
  await archive.add("Unit_0/Unit.xml", new TextReader(`<Unit><WorkFlow><Nodes>${items}</Nodes></WorkFlow></Unit>`), {
    useWebWorkers: false,
  })
  return Buffer.from(await archive.close())
}
