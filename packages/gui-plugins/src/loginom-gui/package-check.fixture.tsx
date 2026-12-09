import { Slot, type Plugin } from "@opencode/plugin/gui"
import type { Entry } from "@opencode/plugin/gui/host"
import { Option } from "effect"
import { createSignal } from "solid-js"
import type { CheckReport } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import definition from "./index"
import { PackageCheckResult, readCheckReport } from "./package-check-result"

const report: CheckReport = {
  name: "Sales.lgp",
  source: "file",
  packageGuid: "97af97c3-efa5-4149-8dcb-fb2100becf01",
  nodeCount: 2,
  findings: [
    {
      observation: "Repeated filter",
      question: "Should the same date rule apply to both branches?",
      where: "Sales · Regions; Sales · Cities",
      suggestion: "Filter before splitting the branches.",
      nodeGuids: ["f6f7a460-ab0a-4b6c-88a5-d6c94f5f9c93", "c274db95-06a0-4bff-b821-aeeb49432a04"],
    },
    { observation: "Missing module note", where: "Sales", suggestion: "Document what the module does.", nodeGuids: [] },
  ],
}

export const packageCheckPlugin: Entry = {
  ...definition,
  id: "package-check-test",
  windowEntry: async () => ({
    default: (ctx: Parameters<Plugin.Setup<typeof definition>>[0]) => {
      ctx.add(Slot, {
        at: "window.bottom",
        render: () => {
          const [event, setEvent] = createSignal("")
          const [view, setView] = createSignal<"review" | "empty" | "simple" | "branch">("review")

          const withEdit: CheckReport = { ...report, findings: [...report.findings, {
            observation: "The group title omits its dimension", suggestion: "Name the grouping by region.",
            where: "Sales · Group", nodeGuids: ["e6f7a460-ab0a-4b6c-88a5-d6c94f5f9c94"],
            edit: { mode: "rename_only", nodeType: "transform.group_data", nodeGuid: "e6f7a460-ab0a-4b6c-88a5-d6c94f5f9c94", before: "Group", label: "Regional sales" },
          }] }

          const withBranch = Option.getOrThrow(readCheckReport({
            ...withEdit,
            source: "loginom",
            sourceVerified: true,
            planID: "a".repeat(64),
            findings: [...withEdit.findings, {
              observation: "The total is repeated on every row.", suggestion: "Compute a single total for the report.",
              where: "Sales · Group", nodeGuids: ["e6f7a460-ab0a-4b6c-88a5-d6c94f5f9c94"],
              edit: {
                mode: "branch",
                title: "Summary totals",
                moduleGuid: "97af97c3-efa5-4149-8dcb-fb2100becf01",
                steps: [{
                  key: "aggregate",
                  label: "Calculate totals",
                  nodeType: "variables.from_table",
                  operation: "aggregate",
                  parameters: { fields: [{ field: { kind: "input_field", name: "Revenue" }, aggregations: ["sum"] }] },
                  inputs: [{ kind: "existing", ref: "e6f7a460-ab0a-4b6c-88a5-d6c94f5f9c94", output: 0, input: 0,
                    port: "data", sourceLabel: "Group", sourceType: "transform.group_data" }],
                }, {
                  key: "format",
                  label: "Totals table",
                  nodeType: "variables.to_table",
                  operation: "columns",
                  parameters: {},
                  inputs: [{ kind: "step", ref: "aggregate", output: 0, input: 0, port: "variables",
                    sourceLabel: "Calculate totals", sourceType: "variables.from_table" }],
                }],
                verify: { step: "format", rows: 1, columns: ["Revenue"] },
              },
            }],
          }))

          return (
            <div class="w-full max-w-3xl px-3">
              <PackageCheckResult
                report={{ review: report, empty: { ...report, findings: [] }, simple: withEdit, branch: withBranch }[view()]}
                t={ctx.t}
                show={({ text, nodeGuids }) => setEvent(`${text}: ${nodeGuids.length} nodes`)}
                improve={() => setEvent("Conversation opened")}
              />
              <button type="button" onClick={() => setView("simple")}>Show an actionable report</button>
              <button type="button" onClick={() => setView("branch")}>Show a structural report</button>
              <button type="button" onClick={() => setView("empty")}>Show a clean report</button>
              <output>{event()}</output>
            </div>
          )
        },
      })
    },
  }),
}
