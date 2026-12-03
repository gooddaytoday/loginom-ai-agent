import { expect, test } from "bun:test"
import { projectVerifiedSavePair } from "../src/package-review-schema"
import { savedPackageWithNodes } from "./fixture/text-import-package"

const revision = "ab".repeat(32)
const filterGuid = "fc23ee66-98eb-4909-97f6-ec3cf3ccb07d"
const importGuid = "fd01fb77-1e3c-4826-8ffa-59fcb8e3097c"

test("a Save pair carries both paths and revision, with only the cleaned review settings", async () => {
  const lgp = (marker: string) =>
    savedPackageWithNodes(`
      <Item Guid="${filterGuid}" DisplayName="Filter">
        <Component><Engine xsi:type="TBGFilterDataEngine"><Filter>
          <Item Name="Authorization" RelationType="frtEqual" CompareValue="${marker}"/>
        </Filter></Engine></Component>
      </Item>
      <Item Guid="${importGuid}" DisplayName="CSV">
        <Component><Engine xsi:type="TBGImportTextFile" FileName="https://example.invalid/sales.csv?demo=${marker}"/></Component>
      </Item>
    `)

  const [beforeBytes, afterBytes] = await Promise.all([lgp("raw-before-fixture"), lgp("raw-after-fixture")])
  const filter_conditions = [{ field: "Authorization", relation: "frtEqual", join: null, value: "[redacted]" }]

  const original = {
    path: "/analyst/Sales.lgp",
    bytes: beforeBytes,
    settings: (guid: string) => (guid === filterGuid ? { filter_conditions } : undefined),
  }

  const copy = {
    path: "/analyst/copies/Sales.lgp",
    bytes: afterBytes,
    settings: (guid: string) => {
      if (guid === filterGuid) return { filter_conditions, hidden_filter_changed: true }
      if (guid === importGuid) return { text_import: { file_or_url: "https://example.invalid/sales.csv" } }
    },
  }

  const pair = await projectVerifiedSavePair({ revision, original, copy })
  expect(pair).toMatchObject({
    revision,
    before: {
      packagePath: original.path,
      complete: true,
      workflows: [{ nodes: [{ filter_conditions }, { guid: importGuid }] }],
    },
    after: {
      packagePath: copy.path,
      complete: true,
      workflows: [{ nodes: [{ filter_conditions, hidden_filter_changed: true }, { guid: importGuid }] }],
    },
  })
  expect(pair?.before.workflows[0]?.nodes[1]?.text_import).toBeUndefined()
  expect(pair?.after.workflows[0]?.nodes[1]?.text_import).toEqual({ file_or_url: "https://example.invalid/sales.csv" })
  expect(JSON.stringify(pair)).not.toContain("raw-before-fixture")
  expect(JSON.stringify(pair)).not.toContain("raw-after-fixture")

  expect(await projectVerifiedSavePair({ revision, original, copy: { ...copy, path: original.path } })).toBeUndefined()
  expect(
    await projectVerifiedSavePair({ revision, original, copy: { ...copy, bytes: new Uint8Array() } }),
  ).toBeUndefined()
})
