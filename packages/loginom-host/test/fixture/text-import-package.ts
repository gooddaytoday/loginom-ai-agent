import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"

export function savedPackageWithNodes(nodes: string) {
  return savedPackage(`<WorkFlow><Nodes>${nodes}</Nodes></WorkFlow>`)
}

export async function savedPackage(...workflows: string[]) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  await zip.add("PackageInfo.xml", new TextReader('<PackageInfo Name="Fixture"/>'), { useWebWorkers: false })
  for (const [index, workflow] of workflows.entries())
    await zip.add(
      `Unit_${index}/Unit.xml`,
      new TextReader(`
    <Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      ${workflow}
    </Unit>
  `),
      { useWebWorkers: false },
    )
  return zip.close()
}
