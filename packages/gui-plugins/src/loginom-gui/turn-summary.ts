import { decodeLoginomMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import type { Plugin } from "@opencode/plugin/gui"
import { getDirectory, getFilename } from "@opencode/util/path"
import type definition from "./index"

type Copy = Pick<Parameters<Plugin.Setup<typeof definition>>[0], "t">

/** Names the confirmed action of a tool call when its receipt supports a summary. */
export function summarizeCall(copy: Copy, call: SessionMessageAssistantTool) {
  if (!call.name.startsWith("loginom_") || call.state.status !== "completed") return

  const metadata = call.state.metadata

  if (metadata?.loginomPending === true || metadata?.isError === true) return

  const facts = decodeLoginomMetadata(metadata?.loginom)

  if (facts?.state !== "settled" || facts.status !== "SUCCEEDED") return

  if (facts.kind !== "read" && facts.node?.type.startsWith("imports.") && facts.ports?.length)
    return copy.t("turn.action.import")

  switch (facts.kind) {
    case "save": {
      const saved = facts.evidence?.find((item) => item.kind === "saved")

      if (!saved) return

      const name = getFilename(saved.path)
      const directory = getDirectory(saved.path).replace(/\/$/, "") || "/"


      if (name) return copy.t("turn.action.save", { name, directory })
      break
    }

    case "add":
    case "configure":
    case "execute":
    case "read": {
      const name = facts.node?.label

      if (name) return copy.t(`turn.action.${facts.kind}`, { name })
      break
    }

    case "export": {
      const name = facts.files?.[0]?.name

      if (name) return copy.t("turn.action.export", { name })
      break
    }
  }
}
