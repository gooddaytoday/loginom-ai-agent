import type { SessionMessageInfo } from "@opencode/client/promise"
import { Option } from "effect"
import { decodeFacts, nativeFailure, verifiedFailureNode } from "../step-phrase"
import { guid, readStepNode, type Node, type StepNode, type Workflow } from "./contract"

export type NodeMarks = ReadonlyMap<string, "error" | "changed">

/** What this conversation's steps did to each node: a confirmed failure, or else a change. */
export function nodeMarks(messages: readonly SessionMessageInfo[], revert?: string): NodeMarks {
  const marks = new Map<string, "error" | "changed">()
  const boundary = revert ? messages.findIndex((message) => message.id === revert) : -1

  for (const message of boundary === -1 ? messages : messages.slice(0, boundary)) {
    if (message.type !== "assistant") continue

    for (const part of message.content) {
      if (part.type !== "tool" || !part.name.startsWith("loginom_")) continue

      if (part.state.status !== "completed" && part.state.status !== "error") continue
      const metadata = part.state.metadata ?? {}
      const facts = Option.getOrUndefined(decodeFacts(metadata.loginom))
      const failed = verifiedFailureNode(nativeFailure(facts))

      if (failed) {
        marks.set(failed.node_id, "error")
        continue
      }

      if (facts?.status !== "SUCCEEDED" || !["add", "configure", "execute"].includes(facts.kind ?? "")) continue
      const step = Option.getOrUndefined(readStepNode(metadata))
      const id = step && guid(step.node_id)

      if (!id) continue

      // A successful run or setup answers an earlier failure; a bare run changes nothing.
      if (facts.kind !== "execute") marks.set(id, "changed")
      else if (marks.get(id) === "error") marks.delete(id)
    }
  }

  return marks
}

export function workflowKey(node: StepNode) {
  return JSON.stringify([node.document_id, node.workflow_id])
}

/** One node per workflow that a step of this conversation names, so its diagram can be checked before offering it. */
export function stepTargets(messages: readonly SessionMessageInfo[]) {
  const targets = new Map<string, { node: StepNode; failed: boolean }>()

  for (const message of messages) {
    if (message.type !== "assistant") continue

    for (const part of message.content) {
      if (part.type !== "tool" || !part.name.startsWith("loginom_")) continue

      if (part.state.status !== "completed" && part.state.status !== "error") continue
      const metadata = part.state.metadata ?? {}
      const failed = verifiedFailureNode(nativeFailure(Option.getOrUndefined(decodeFacts(metadata.loginom))))
      const node = failed ?? Option.getOrUndefined(readStepNode(metadata))

      // A failed node is the one worth reading the saved package for; a later success does not take that away.
      if (node && (failed || !targets.get(workflowKey(node))?.failed))
        targets.set(workflowKey(node), { node, failed: !!failed })
    }
  }

  return targets
}

/** A node's own mark; a submodel also carries an error from inside it. */
export function markOf(node: Node, marks: NodeMarks, submodel?: Workflow): "error" | "changed" | undefined {
  if (submodel && hasError(submodel, marks)) return "error"

  if (node.guid && !node.boundary_role) return marks.get(node.guid)
}

function hasError(workflow: Workflow, marks: NodeMarks): boolean {
  return (
    workflow.nodes.some((node) => !node.boundary_role && !!node.guid && marks.get(node.guid) === "error") ||
    workflow.submodels.some((model) => hasError(model, marks))
  )
}
