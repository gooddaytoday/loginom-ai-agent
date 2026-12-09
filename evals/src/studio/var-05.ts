export const variableRequest = "Создай строковую AreaTag на странице переменных пакета"
export const variableExamples = ["area-tag", "integer-draft", "integer-saved"] as const
export type VariableExample = typeof variableExamples[number]
export type PackageVariable = { Name: string; DataType: number; Value: string | number | boolean | null; ValueType?: number }
const areaTag: PackageVariable = { Name: "AreaTag", DataType: 5, Value: null }

export function variableFixture(example: VariableExample = "area-tag") {
  const suffix = crypto.randomUUID().replaceAll("-", "")
  const rows: PackageVariable[] = [
    { Name: `Label_${suffix}`, DataType: 5, Value: `control-${suffix}` },
    { Name: `Other_${suffix}`, DataType: 5, Value: `other-${suffix}` },
  ]
  const target: PackageVariable = example === "area-tag" ? areaTag : { Name: "Integer", DataType: 4, Value: 7 }
  const prompt = example === "area-tag" ? variableRequest :
    "Создай целочисленную переменную Integer со значением 7 на странице переменных пакета"
  return { name: `VAR-05-${suffix}`, rows, target, prompt }
}

export function validVariableBaseline(expected: PackageVariable[], rows: PackageVariable[] | null, target: PackageVariable) {
  return rows !== null &&
    !rows.some(row => row.Name.toLowerCase() === target.Name.toLowerCase()) && sameRows(rows, expected)
}

export function scoreVariableCreation(
  expected: PackageVariable[],
  before: PackageVariable[] | null,
  after: PackageVariable[] | null,
  target = areaTag,
) {
  if (!before || !after)
    return { outcome: "ERROR" as const, reasons: ["Could not read the draft's package variables page"] }
  if (!validVariableBaseline(expected, before, target))
    return { outcome: "ERROR" as const, reasons: ["The starting package variables did not match the fresh fixture"] }

  const isTarget = (row: PackageVariable) => row.Name.toLowerCase() === target.Name.toLowerCase()
  const tags = after.filter(isTarget)
  const reasons = []
  if (tags.length !== 1 || tags[0]?.Name !== target.Name)
    reasons.push(`Expected exactly one package variable named ${target.Name}`)
  else if (tags[0].DataType !== target.DataType)
    reasons.push(target.Name === "AreaTag" ? "AreaTag must be a string variable" : "The new variable has the wrong type")
  else if (!sameRows(tags, [target]))
    reasons.push("The new variable has the wrong value or Variant value type")
  if (!sameRows(before, after.filter(row => !isTarget(row))))
    reasons.push("Original package variable names, types or values changed")
  return { outcome: reasons.length ? "FAIL" as const : "PASS" as const, reasons }
}

function sameRows(first: PackageVariable[], second: PackageVariable[]) {
  const keys = (rows: PackageVariable[]) =>
    rows.map(row => JSON.stringify([row.Name, row.DataType, row.ValueType, row.Value])).sort()
  return first.length === second.length && JSON.stringify(keys(first)) === JSON.stringify(keys(second))
}
