import type { DiagnosticsStatus } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"

export function diagnosticsRows(status: DiagnosticsStatus | undefined) {
  return [
    { id: "loginom", ok: status?.loginom === "starting" ? null : status?.loginom === "ready", tab: "loginom" },
    { id: "model", ok: status?.model?.available === true, tab: "models" },
    { id: "help", ok: status?.help === true, tab: "about" },
    // Nobody can connect an outside catalog to the closed network, so the bundled one is enough there.
    { id: "catalog", ok: status?.network === "closed" && status.catalog.bundled, tab: "catalog" },
    { id: "policy", ok: !!status && status.policy.state !== "invalid", tab: undefined },
    { id: "network", ok: !!status?.network && status.policy.state !== "invalid", tab: "general" },
    { id: "service", ok: !!status, tab: "servers" },
    { id: "journal", ok: null, tab: undefined },
  ] as const
}
