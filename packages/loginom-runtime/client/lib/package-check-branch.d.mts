type BranchInput = {
  readonly kind: "existing" | "step"
  readonly ref: string
  readonly output: number
  readonly input: number
  readonly port: "data" | "variables"
}

interface BranchStep {
  readonly key: string
  readonly label: string
  readonly nodeType: string
  readonly operation: string
  readonly parameters: Record<string, unknown>
  readonly inputs: readonly BranchInput[]
}

interface ProposedBranch {
  readonly mode: "branch"
  readonly title: string
  readonly steps: readonly BranchStep[]
  readonly verify: { readonly step: string; readonly rows: number; readonly columns: readonly string[] }
}

interface BranchSource {
  readonly key: readonly string[]
  readonly variable_source_guid?: string | null
  readonly nodes: readonly {
    readonly label: string
    readonly type: string
    readonly guid: string | null
    readonly boundary_role?: string
    readonly ports: readonly {
      readonly direction: "input" | "output"
      readonly kind: string
      readonly index: number
      readonly guid: string | null
    }[]
  }[]
  readonly links: readonly {
    readonly source: { readonly node_guid: string | null }
    readonly target: { readonly node_guid: string | null }
  }[]
}

type BranchTrial = {
  readonly status: "completed"
  readonly nodeGuid: string
  readonly columns: readonly { readonly name: string; readonly type: string }[]
} | {
  readonly status: "unconfirmed"
}

export function prepareCheckedBranch<T extends ProposedBranch>(
  edit: T,
  entries: readonly { workflow: BranchSource }[],
  trials?: readonly BranchTrial[],
): Omit<T, "steps"> & {
  moduleGuid: string
  steps: readonly (Omit<T["steps"][number], "inputs"> & {
    readonly inputs: readonly (BranchInput & {
      readonly sourceLabel: string
      readonly sourceType: string
      readonly sourcePortGuid?: string
    })[]
  })[]
}

export function describeCheckedBranchNodeTypes(nodeTypes?: readonly string[]): readonly {
  readonly nodeType: string
  readonly title: string
  readonly operations: readonly string[]
  readonly tableInputs: string
  readonly variableInputs: string
  readonly tableOutputs: number
  readonly variableOutputs: number
  readonly parameters?: object
}[]
