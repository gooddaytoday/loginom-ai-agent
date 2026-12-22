import { ManualEdits } from "@loginom-ai-agent/loginom-host/manual-edits"
import { createLatest, type Context } from "@opencode/plugin/gui"
import type { ToolRendererProps } from "@opencode/plugin/gui/builtin"
import { Option, Schema } from "effect"
import { createMemo, For, Show } from "solid-js"
import { uploadName } from "./import-source-label"
import { locateNode } from "./package-schema/machine"
import type { PackageSchemaNavigation } from "./package-schema/renderer"

const noticeClass =
  "mb-1.5 min-w-0 rounded border-s-[3px] border-v2-state-border-info bg-v2-state-bg-info px-2.5 py-2 text-v2-text-text-base wrap-anywhere"

const renameFields = {
  kind: Schema.Literal("node_renamed"),
  before: Schema.String,
  saved: Schema.String,
  repair: Schema.optional(Schema.Struct({ prompt: Schema.NonEmptyString })),
}

const decodeRename = Schema.decodeUnknownOption(
  Schema.Struct({ ...renameFields, nodeId: Schema.NonEmptyString, observedBeforeSave: Schema.String }),
)

const comparedGraph = {
  status: Schema.Literal("compared"),
  changes: Schema.Array(Schema.Unknown),
}

const attribution = Schema.Literals(["observed_during_save", "unconfirmed"])

const decodeSavedGraph = Schema.decodeUnknownOption(Schema.Struct({ ...comparedGraph, renameAttribution: attribution }))

const decodeManualEdits = Schema.decodeUnknownOption(ManualEdits)

type Edit = typeof ManualEdits.Type.edits[number]

const readGraphFields = Schema.decodeUnknownOption(
  Schema.Struct({
    v: Schema.Literal(1),
    manualEdits: Schema.optional(Schema.Unknown),
    savedPackageGraph: Schema.optional(Schema.Unknown),
  }),
)

export function readManualEdits(value: ToolRendererProps["metadata"]["loginom"]) {
  const fields = Option.getOrUndefined(readGraphFields(value))

  return Option.getOrUndefined(decodeManualEdits(fields?.manualEdits))
}

function readSavedRenames(value: ToolRendererProps["metadata"]["loginom"]) {
  const fields = Option.getOrUndefined(readGraphFields(value))
  const graph = Option.getOrUndefined(decodeSavedGraph(fields?.savedPackageGraph))

  if (!graph) return []

  return graph.changes.flatMap((change) => {
    const rename = Option.getOrUndefined(decodeRename(change))

    if (!rename) return []

    return {
      ...rename,
      byLoginom: graph.renameAttribution === "observed_during_save" && rename.before === rename.observedBeforeSave,
    }
  })
}

export function hasGraphNotices(value: ToolRendererProps["metadata"]["loginom"]) {
  const report = readManualEdits(value)

  return (report !== undefined && report.edits.length + report.omitted > 0) || readSavedRenames(value).length > 0
}

export function GraphNotices(props: {
  ctx: Context
  metadata: ToolRendererProps["metadata"]
  detailed: boolean
  canInspect: boolean
  schema: PackageSchemaNavigation
}) {
  const t = props.ctx.t
  const editsReport = createMemo(() => readManualEdits(props.metadata.loginom))
  const edits = () => editsReport()?.edits ?? []
  const omitted = () => editsReport()?.omitted ?? 0

  const inspection = createMemo(() => {
    if (!props.detailed || !props.canInspect || !edits().some((edit) => edit.kind !== "node_removed")) return

    return props.schema.preview()
  })

  const preview = createLatest(inspection, async ({ key, load }) => ({ key, snapshot: await load() }))

  const renames = createMemo(() => readSavedRenames(props.metadata.loginom))

  const name = (label: string) => uploadName(label.trim()) || t("graph.node.unnamed")

  const summary = () => {
    const phrases = edits()
      .slice(0, 3)
      .map((edit) => editPhrase(t, edit))

    const remaining = edits().length - phrases.length + omitted()

    if (remaining) phrases.push(props.ctx.plural("graph.edits.more", remaining))
    const list = new Intl.ListFormat(props.ctx.locale.locale()).format(phrases)

    return t("graph.edits.summary", { edits: list })
  }

  const openNode = (guid: string) => {
    const current = inspection()
    const result = preview.latest

    if (!current || preview.loading || !result?.snapshot || result.key !== current.key) return

    if (!locateNode(result.snapshot, guid)) return

    return () => {
      const session = props.ctx.sessions.current()

      if (session && inspection() === current) props.schema.openNode(session, guid)
    }
  }

  function NodeName(node: { guid: string; label: string }) {
    return (
      <Show when={openNode(node.guid)} fallback={name(node.label)}>
        {(open) => (
          <button
            type="button"
            class="cursor-pointer text-left text-v2-text-text-accent underline underline-offset-2"
            onClick={() => open()()}
          >
            {name(node.label)}
          </button>
        )}
      </Show>
    )
  }

  const subject = (edit: Edit) => {
    switch (edit.kind) {
      case "node_added":
        return <NodeName guid={edit.node.guid} label={edit.node.label} />
      case "node_removed":
        return name(edit.node.label)
      case "node_moved":
        return <NodeName guid={edit.guid} label={edit.label} />
      case "node_renamed":
        return <NodeName guid={edit.guid} label={edit.to} />
      case "link_added":
      case "link_removed":
        return (
          <>
            <NodeName guid={edit.link.source} label={edit.sourceLabel} /> {t("graph.detail.endpoints")}{" "}
            <NodeName guid={edit.link.target} label={edit.targetLabel} />
          </>
        )
    }
  }

  return (
    <>
      <Show when={edits().length + omitted() > 0}>
        <div class={noticeClass}>
          <Show when={props.detailed} fallback={<p>{summary()}</p>}>
            <p>{t("graph.edits")}</p>
            <ul class="my-1 list-disc space-y-1 ps-5">
              <For each={edits()}>
                {(edit) => (
                  <li>
                    {subject(edit)}
                    <div>{editPhrase(t, edit, true)}</div>
                  </li>
                )}
              </For>
            </ul>
            <Show when={omitted() > 0}>
              <p>{props.ctx.plural("graph.edits.more", omitted())}</p>
            </Show>
          </Show>
        </div>
      </Show>
      <For each={renames()}>
        {(rename) => (
          <div class={noticeClass}>
            <p>
              {t(rename.byLoginom ? "graph.saved.renamed" : "graph.saved.different", {
                before: name(rename.before),
                after: name(rename.saved),
              })}
            </p>
            <Show when={props.ctx.screen.current() && rename.repair?.prompt}>
              {(prompt) => (
                <button
                  type="button"
                  class="mt-1 cursor-pointer text-v2-text-text-accent underline underline-offset-2"
                  onClick={() => {
                    const composer = props.ctx.screen.current()?.composer

                    if (!composer) return

                    composer.insert(composer.text() ? "\n\n" + prompt() + "\n\n" : prompt())
                    composer.focus()
                  }}
                >
                  {t("graph.saved.repair")}
                </button>
              )}
            </Show>
          </div>
        )}
      </For>
    </>
  )
}

function editPhrase(t: Context["t"], edit: Edit, detailed = false) {
  const key = detailed ? `graph.detail.${edit.kind}` : `graph.edit.${edit.kind}`
  const name = (label: string) => uploadName(label.trim()) || t("graph.node.unnamed")

  switch (edit.kind) {
    case "node_added":
    case "node_removed":
      return t(key, { node: name(edit.node.label) })
    case "node_renamed":
      return t(key, { before: name(edit.from), node: name(edit.to) })
    case "node_moved":
      return t(key, { node: name(edit.label), fromX: edit.from.x, fromY: edit.from.y, toX: edit.to.x, toY: edit.to.y })
    case "link_added":
    case "link_removed":
      return t(key, {
        source: name(edit.sourceLabel),
        target: name(edit.targetLabel),
        output: edit.link.output,
        input: edit.link.input,
      })
  }
}
