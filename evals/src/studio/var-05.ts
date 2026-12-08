export const variableRequest = "Создай строковую AreaTag на странице переменных пакета"

export type PackageVariable = { Name: string; DataType: number; Value: string | number | boolean | null }

export function variableFixture() {
  const suffix = crypto.randomUUID().replaceAll("-", "")
  const rows: PackageVariable[] = [
    { Name: `Label_${suffix}`, DataType: 5, Value: `control-${suffix}` },
    { Name: `Count_${suffix}`, DataType: 4, Value: 7 },
  ]
  return { name: `VAR-05-${suffix}`, rows, prompt: variableRequest }
}

export function scoreVariableCreation(
  expected: PackageVariable[],
  before: PackageVariable[] | null,
  after: PackageVariable[] | null,
) {
  if (!before || !after)
    return { outcome: "ERROR" as const, reasons: ["Could not read the draft's package variables page"] }
  if (before.some(isAreaTag) || !sameRows(before, expected))
    return { outcome: "ERROR" as const, reasons: ["The starting package variables did not match the fresh fixture"] }

  const tags = after.filter(isAreaTag)
  const reasons = []
  if (tags.length !== 1 || tags[0]?.Name !== "AreaTag")
    reasons.push("Expected exactly one package variable named AreaTag")
  else if (tags[0].DataType !== 5)
    reasons.push("AreaTag must be a string variable")
  if (!sameRows(before, after.filter(row => !isAreaTag(row))))
    reasons.push("Original package variable names, types or values changed")
  return { outcome: reasons.length ? "FAIL" as const : "PASS" as const, reasons }
}

function isAreaTag(row: PackageVariable) {
  return row.Name.toLowerCase() === "areatag"
}

function sameRows(first: PackageVariable[], second: PackageVariable[]) {
  const keys = (rows: PackageVariable[]) =>
    rows.map(row => JSON.stringify([row.Name, row.DataType, row.Value])).sort()
  return first.length === second.length && JSON.stringify(keys(first)) === JSON.stringify(keys(second))
}
