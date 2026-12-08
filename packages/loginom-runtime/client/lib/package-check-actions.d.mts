interface CheckedNode {
  type: string
  boundary_role?: string
  filter_conditions?: readonly {
    field: string
    field_kind?: "input_field" | "row_number" | "unknown"
    relation: string
    value: string | null
    lower_bound?: string | null
    upper_bound?: string | null
  }[]
  sorting_keys?: readonly { field: string; direction: string }[]
}
export function checkedNodeActions(node: CheckedNode): { type: string; modes: readonly string[] } | undefined
export function verifyCheckedSettings(node: CheckedNode, mode: string, parameters: Record<string, unknown>): void
