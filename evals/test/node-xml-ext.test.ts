import { expect, test } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { unzip } from "../src/artifact"
import { readNodeXml } from "../src/node-xml"

const xsiType = "{http://www.w3.org/2001/XMLSchema-instance}type"

test("reads component, vendor and special port metadata together with the legacy fields", async () => {
  const xml = await inspectPackage(async (destination) => {
    const unit = `<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <Vendors><Item Guid="derived-vendor"><Vendor BaseNodeGuid="body"/></Item></Vendors>
      <WorkFlow><Nodes>
        <Item Guid="loop" VendorGuid="loop-vendor">
          <Component xsi:type="TBGLoopComponent" ReferencedVendorGuid="derived-vendor"/>
        </Item>
        <Item Guid="custom" VendorGuid="custom-vendor">
          <InputPorts><Item Name="JoinedVariables" Guid="joined"/><Item Name="Params" Guid="params"/></InputPorts>
          <OutputPorts><Item Name="Answers" Guid="answers"/></OutputPorts>
          <ServiceInputPorts><Item Name="ControlVariables" Guid="control"/></ServiceInputPorts>
          <ServiceOutputPorts><Item Name="DataTree" Guid="tree"/></ServiceOutputPorts>
          <Component><Engine xsi:type="TBGCustomModelComponentEngine" Mode="Strict"/></Component>
        </Item>
      </Nodes></WorkFlow>
    </Unit>`
    const create = Bun.spawnSync(["python3", "-B", "-c",
      "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as package: package.writestr('Unit_0/Unit.xml', sys.argv[2])",
      destination, unit])
    if (create.exitCode !== 0) throw Error(create.stderr.toString())
  })

  const [loop, custom] = xml.nodes
  expect(loop?.type).toBe("TBGLoopComponent")
  expect(loop?.component?.[xsiType]).toBe("TBGLoopComponent")
  expect(loop?.vendor_guid).toBe("loop-vendor")
  expect(loop?.referenced_vendor_guid).toBe("derived-vendor")
  expect(loop?.base_node_guid).toBe("body")
  expect(custom?.type).toBe("TBGCustomModelComponentEngine")
  expect(custom?.engine).toEqual({ [xsiType]: "TBGCustomModelComponentEngine", Mode: "Strict" })
  expect(custom?.inputs).toEqual({ joined: "JoinedVariables", params: "Params" })
  expect(custom?.outputs).toEqual({ answers: "Answers" })
  expect(custom?.control_ports).toEqual([{ Name: "ControlVariables", Guid: "control" }])
  expect(custom?.special_ports).toEqual([
    { direction: "input", attributes: { Name: "JoinedVariables", Guid: "joined" } },
    { direction: "input", attributes: { Name: "Params", Guid: "params" } },
    { direction: "output", attributes: { Name: "Answers", Guid: "answers" } },
    { direction: "service_output", attributes: { Name: "DataTree", Guid: "tree" } },
  ])
})

test("reads a DataTree output from a saved Loginom package", async () => {
  const fixture = "../../docs/node-development/nodes/trees-treetodata/fixtures/modes/composite-source.lgp"
  const xml = await inspectPackage((destination) => cp(path.resolve(import.meta.dir, fixture), destination))
  const tree = xml.nodes.find((node) => node.type === "TBGJSONToTreeEngine")
  expect(tree?.special_ports).toEqual([{
    direction: "output",
    attributes: { Name: "DataTree", Guid: "f78f5144-f8a0-30a4-8323-ed7b6402665f", DisplayName: "Выходное дерево данных" },
  }])
  expect(tree?.outputs).toEqual({ "f78f5144-f8a0-30a4-8323-ed7b6402665f": "DataTree" })
})

test("reads a chain of ModelUnit workflows without renumbering the flat scopes", async () => {
  const fixture = "../../packages/loginom-host/test/fixtures/package-docs/deep.lgp"
  const xml = await inspectPackage((destination) => cp(path.resolve(import.meta.dir, fixture), destination))
  const scope = (index: number) => `Unit_0/Unit.xml:${index}`
  const [root, first, second, third] = [scope(0), scope(1), scope(2), scope(3)] as const
  expect(xml.model_units?.map(({ parent_scope, scope, owner_node_id }) => [parent_scope, scope, owner_node_id]))
    .toEqual([[root, first, "model-1"], [first, second, "model-2"], [second, third, "model-3"]])
  expect(xml.nodes.find((node) => node.id === "javascript-node")?.scope).toBe(third)
  expect(xml.links.map((link) => link.scope)).toEqual([root])
})

async function inspectPackage(writePackage: (destination: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "node-xml-ext-"))
  try {
    const packagePath = path.join(root, "package.lgp")
    await writePackage(packagePath)
    if (!await unzip(packagePath, path.join(root, "unpacked"))) throw Error("Invalid fixture archive")
    const result = await readNodeXml(root)
    if ("invalid" in result) throw Error(result.invalid)
    return result
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
