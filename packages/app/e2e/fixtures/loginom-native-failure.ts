// Run the Dock and session publisher under Bun, separately from Playwright's browser runner.
import { Agent } from "@opencode/schema/agent"
import { Event } from "@opencode/schema/event"
import { Model } from "@opencode/schema/model"
import { SessionEvent } from "@opencode/schema/session-event"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { Effect, Schema } from "effect"
import type { Bus } from "../../../core/src/bus"
import { createLLMEventPublisher } from "../../../core/src/session/runner/publish-llm-event"
import { dockToolResult } from "../../../loginom-agent/src/dock"
import { decodeLoginomMetadata } from "../../../loginom-agent/src/loginom-metadata"
import { ManualEdits } from "../../../loginom-host/src/manual-edits"
import { withLoginomMetadata } from "../../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
import { loginomFeedMetadata } from "../../../loginom-runtime/client/lib/user-results.mjs"

const Input = Schema.Struct({
  id: Schema.NonEmptyString,
  guid: Schema.NonEmptyString,
  operationId: Schema.NonEmptyString,
  manualEdits: ManualEdits,
})

const { id, guid, operationId, manualEdits } = Schema.decodeUnknownSync(Schema.fromJsonString(Input))(await Bun.stdin.text())

const tool = "dock_node_apply"

const failureEdits = { manualEdits, verificationStale: true as const }

const progress = {
  loginom: decodeLoginomMetadata(undefined, {
    toolCallId: id,
    operation: { operationId, state: "running" },
    host: failureEdits,
  }),
}

const reason = "Loginom не ответил"

const raw = {
  result_version: "user-v1",
  operation_id: operationId,
  state: "settled",
  status: "FAILED",
  attempt: 1,
  execution: { execution_id: "execute-import", status: "failed" },
  node: { node_id: guid, label: "Продажи", type: "imports.text" },
  error: {
    code: "NODE_EXECUTION_FAILED",
    message: reason,
    native: { source: "native_group_error_details", message: reason },
  },
}

const reply = { content: [{ type: "text", text: JSON.stringify(raw) }], structuredContent: raw }

const projection = loginomFeedMetadata(reply, { tool, facts: undefined, inputReceipt: undefined })

if (!projection || projection.error?.source !== "loginom") throw Error("The runtime returned no native error")

const { error, ...receipt } = projection

const runtimeReply = withLoginomMetadata(
  { ...reply, _meta: { loginomFields: { error } } },
  { receipt: { ...receipt, state: "settled" } },
)

const failure = await dockToolResult(runtimeReply, 1, { toolCallId: id, failureEdits }).catch((cause: unknown) => cause)

if (!(failure instanceof Tool.Error)) throw Error("Dock returned no failed tool result")

const sessionID = SessionID.make("ses_structured_node_failure")

let terminal: SessionEvent.Tool.Failed["data"] | undefined

const bus: Pick<Bus.Interface, "publish"> = {
  publish: (definition, data) =>
    Effect.sync(() => {
      if (definition.type === SessionEvent.Tool.Failed.type)
        terminal = Schema.decodeUnknownSync(SessionEvent.Tool.Failed.data)(data)

      const payload = {
        id: Event.ID.create(),
        type: definition.type,
        created: 0,
        data,
        ...(definition.durable && {
          durable: { aggregateID: sessionID, seq: Event.Seq.make(0), version: Event.Version.make(definition.durable.version) },
        }),
      }

      // SAFETY: the stub echoes the definition's data and supplies the durable envelope only for durable events.
      return payload as Event.Payload<typeof definition>
    }),
}

const publisher = createLLMEventPublisher(bus, {
  sessionID,
  agent: Agent.ID.make("build"),
  model: Model.Ref.parse("test/fixture"),
  providerMetadataKey: "test",
  started: 0,
  assistantMessageID: SessionMessage.ID.create(),
})

await Effect.runPromise(publisher.publish({ type: "tool-call", id, name: "loginom_" + tool, input: { operation_id: operationId } }))

await Effect.runPromise(publisher.progress(id, progress))

await Effect.runPromise(publisher.failTool(id, { type: "tool.execution", message: failure.message }, failure.metadata))

if (!terminal) throw Error("The publisher emitted no failed tool event")

process.stdout.write(JSON.stringify({ progress, failure: terminal }))
