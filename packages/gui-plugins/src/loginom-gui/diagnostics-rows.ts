import type { DiagnosticsStatus } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"

export function diagnosticsRows(status: DiagnosticsStatus | undefined) {
  // Neither a problem nor a success yet: the service starts, or no window has signed in since it did.
  const open = status?.loginom === "starting" || status?.loginom === "unchecked"
  return [
    { id: "loginom", ok: open ? null : status?.loginom === "ready", tab: "loginom" },
    { id: "model", ok: status?.model?.available === true, tab: "models" },
    { id: "help", ok: status?.help === true, tab: "about" },
    { id: "policy", ok: !!status && status.policy.state !== "invalid", tab: undefined },
    { id: "network", ok: !!status?.network && status.policy.state !== "invalid", tab: "network" },
    { id: "service", ok: !!status, tab: "servers" },
  ] as const
}
