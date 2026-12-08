import { Slot, type Plugin } from "@opencode/plugin/gui"
import type { Entry } from "@opencode/plugin/gui/host"
import { createSignal } from "solid-js"
import type { CheckReport } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import definition from "./index"
import { PackageCheckResult } from "./package-check-result"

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
          const [empty, setEmpty] = createSignal(false)
          const [actionable, setActionable] = createSignal(false)
          const withEdit: CheckReport = { ...report, findings: [...report.findings, {
            observation: "The group title omits its dimension", suggestion: "Name the grouping by region.",
            where: "Sales · Group", nodeGuids: ["e6f7a460-ab0a-4b6c-88a5-d6c94f5f9c94"],
            edit: { mode: "rename_only", nodeType: "transform.group_data", nodeGuid: "e6f7a460-ab0a-4b6c-88a5-d6c94f5f9c94", before: "Group", label: "Regional sales" },
          }] }

          return (
            <div class="w-full max-w-3xl px-3">
              <PackageCheckResult
                report={empty() ? { ...report, findings: [] } : actionable() ? withEdit : report}
                t={ctx.t}
                show={({ text, nodeGuids }) => setEvent(`${text}: ${nodeGuids.length} nodes`)}
                improve={() => setEvent("Conversation opened")}
              />
              <button type="button" onClick={() => setActionable(true)}>Show an actionable report</button>
              <button type="button" onClick={() => setEmpty(true)}>
                Show a clean report
              </button>
              <output>{event()}</output>
            </div>
          )
        },
      })
    },
  }),
}
