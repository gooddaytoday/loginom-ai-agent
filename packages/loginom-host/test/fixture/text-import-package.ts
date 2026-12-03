import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"

export async function savedPackageWithNodes(nodes: string) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add("PackageInfo.xml", new TextReader('<PackageInfo Name="Fixture"/>'), { useWebWorkers: false })
  await zip.add(
    "Unit_0/Unit.xml",
    new TextReader(`
    <Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <WorkFlow><Nodes>${nodes}</Nodes></WorkFlow>
    </Unit>
  `),
    { useWebWorkers: false },
  )
  return zip.close()
}
