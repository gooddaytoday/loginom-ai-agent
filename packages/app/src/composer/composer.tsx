import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack, type JSX } from "solid-js"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createMediaQuery } from "@solid-primitives/media"
import { ComposerAddItem, type ComposerAddInput } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Icon } from "@opencode/ui/icon"
import { Keybind } from "@opencode/ui/keybind"
import { Menu } from "@opencode/ui/menu"
import { Slash } from "@opencode/ui/slash"
import { Tooltip } from "@opencode/ui/tooltip"
import { ComposerEditor, ComposerMenuEntry } from "./editor/editor"
import { modelTrouble } from "./field"
import { PlanFirstButton, PlanNote } from "./plan-first"
import { DialogSelectModel, ModelSelectorDrawer } from "@/providers/models/select-dialog"
import { DialogSelectModelUnpaid } from "@/providers/models/unpaid"
import { formatKeybind, useCommand } from "@/shell/commands/command"
import { useLanguage } from "@/runtime/i18n/language"
import { useOptionalPluginHost } from "@/runtime/plugin/host"
import { PluginSlot } from "@/runtime/plugin/render"
import type { ComposerModel } from "./model"
import type { ComposerModelLabel } from "./model-label"
import {
  createModelChipState,
  selectModelChipPending,
  transitionModelChip,
  type ModelChipEvent,
} from "./model-chip-machine"

export function Composer(props: {
  class?: string
  model: ComposerModel
  borderUnderlay?: boolean
  readOnly?: boolean
  suggestionBoundary?: () => HTMLElement | undefined
  suggestionViewport?: () => HTMLElement | undefined
  placeholder?: { render: () => JSX.Element }
  toolbar?: JSX.Element
  /** The conversation so far, once no turn is running. */
  messages?: Parameters<typeof modelTrouble>[0]["messages"]
}) {
  const dialog = useDialog()
  const command = useCommand()
  const language = useLanguage()
  const host = useOptionalPluginHost()

  const addItems = createMemo(() => {
    const model = props.model
    const input = model.extension?.input

    if (props.readOnly || model.mode() !== "normal" || !input) return []

    return (host?.items(ComposerAddItem) ?? []).flatMap((entry) => {
      const actions: ComposerAddInput = {
        draft: input.draft,
        isNewSession: input.isNewSession,
        attach: input.attach,
        openPage: (id) => input.openPage(entry.plugin, id),
      }

      return (entry.value.when?.(actions) ?? true) ? [{ entry, actions }] : []
    })
  })

  const renderAddItems = (run: (action: () => void) => void) => (
    <For each={addItems()}>
      {({ entry, actions }) => (
        <Menu.Item
          shortcut={entry.value.keys?.length ? <Keybind keys={[...entry.value.keys]} variant="neutral" /> : undefined}
          onSelect={() => run(() => entry.value.run(actions))}
          aria-label={entry.value.title}
          aria-description={product() ? entry.value.description : undefined}
        >
          <Show
            when={product()}
            fallback={
              <>
                <Show when={entry.value.icon}>{(icon) => <Icon name={icon()} class="text-v2-icon-icon-muted" />}</Show>
                <span class="min-w-0 truncate">{entry.value.title}</span>
              </>
            }
          >
            <ComposerMenuEntry
              icon={<Show when={entry.value.icon}>{(icon) => <Icon name={icon()} />}</Show>}
              label={entry.value.title}
              description={entry.value.description}
            />
          </Show>
        </Menu.Item>
      )}
    </For>
  )

  const modelName = () => {
    const preview = props.model.model.preview

    if (preview) return preview.model
    const selection = props.model.model.selection
    const model = selection.current()

    if (model) return model.name
    const key = selection.key()

    if (key) return language.t("dialog.model.unavailable", { model: key.modelID })

    return language.t("dialog.model.select.title")
  }

  const modelLabel = () => {
    const preview = props.model.model.preview
    const label = preview ? preview.label : props.model.model.label

    if (label) return label

    return { provider: preview ? preview.provider : props.model.model.providerName, model: modelName() }
  }

  const product = () => !!props.model.product?.()
  const planning = () => props.model.planning

  // Rendered in the flow, so a narrow field grows to show the whole hint.
  const planPlaceholder = { render: () => <>{props.model.view.placeholder?.()}</> }

  // An open conversation spends the line only while the mode is on.
  const planNote = () => !!planning() && (planning()!.on || !!props.model.extension?.input.isNewSession)

  const trouble = createMemo(() => {
    const current = props.model.model.selection.current()

    return modelTrouble({
      loading: props.model.model.loading,
      limited: !!props.model.modelStatus,
      current: current && { id: current.id, providerID: current.provider.id },
      messages: props.messages ?? [],
    })
  })

  const openUnpaid = () => dialog.show(() => <DialogSelectModelUnpaid model={props.model.model.selection} />)

  // The last line of the «+» menu, which stands in for the model and effort chips of the field.
  const menuModel = () => {
    if (props.model.model.loading) return
    const effort = props.model.view.variant?.current()
    const model = modelName()

    return {
      title: language.t("composer.loginom.model"),
      value: effort && effort !== "default" ? `${model} · ${effort}` : model,
      // The free models' dialog has no effort picker, so the menu carries one.
      effort: props.model.model.paid
        ? undefined
        : { title: language.t("composer.loginom.effort"), default: language.t("common.default") },
      onSelect: () => {
        if (!props.model.model.paid) return void openUnpaid()
        void dialog.show(() => <DialogSelectModel model={props.model.model.selection} />, props.model.restoreFocus)
      },
    }
  }

  return (
    <div class="flex flex-col gap-3">
      <Show when={!props.readOnly && props.model.mode() === "normal" && props.model.extension} keyed>
        {(extension) => <PluginSlot at="composer.above" input={extension.input} />}
      </Show>
      <Show when={!props.readOnly && props.model.mode() === "normal" && props.model.trialSkill?.()}>
        {(name) => (
          <div role="status" class="rounded-md bg-v2-background-bg-layer-02 px-3 py-2 text-sm">
            {language.t("prompt.skillTrial", { name: name() })}
          </div>
        )}
      </Show>
      <Show when={props.model.modelStatus}>
        {(status) => (
          <div role="status" class="flex flex-wrap items-center gap-2 text-sm text-v2-state-fg-warning">
            <span>{status().text}</span>
            <Show when={status().retry && !props.readOnly}>
              <Button size="small" variant="neutral" onClick={() => status().retry?.()}>
                {language.t("session.modelStop.retryLimit")}
              </Button>
            </Show>
            <Show when={status().changeModel}>
              <Button size="small" variant="neutral" onClick={() => command.trigger("model.choose")}>
                {language.t("session.modelStop.chooseAlternative")}
              </Button>
            </Show>
          </div>
        )}
      </Show>
      <ComposerEditor
        controller={props.model}
        customFile={props.readOnly ? undefined : props.model.extension?.customFile}
        addItems={
          addItems().length
            ? { render: renderAddItems, replacesAttachment: addItems().some(({ entry }) => entry.value.replacesAttachment) }
            : undefined
        }
        borderUnderlay={props.borderUnderlay}
        readOnly={props.readOnly}
        class={props.class}
        product={
          product()
            ? {
                trouble: trouble(),
                model: menuModel(),
                commandsLabel: language.t("composer.loginom.commands"),
                contextLabel: language.t("composer.loginom.context"),
                contextHint: language.t("composer.loginom.context.hint"),
                planning: planning()?.on,
              }
            : undefined
        }
        modelControlsVisible={!props.model.model.loading || !!props.model.model.preview}
        attachKeybind={command.keybindParts("file.attach")}
        attachShortcut={command.keybind("file.attach")}
        alternateKeybind={[formatKeybind("mod", language.t), "↵"]}
        queueFirstKeybind={[formatKeybind("alt", language.t), "↵"]}
        queueFirstLabel={language.t("session.queue.first")}
        exitShellKeybind={[formatKeybind("esc", language.t)]}
        suggestionBoundary={props.suggestionBoundary}
        suggestionViewport={props.suggestionViewport}
        placeholder={planning()?.on ? planPlaceholder : props.placeholder}
        planControl={
          <Show when={planning()}>
            {(planning) => (
              <PlanFirstButton
                planning={planning()}
                loading={props.model.model.loading}
                keybind={command.keybindParts("agent.cycle")}
              />
            )}
          </Show>
        }
        toolbar={props.toolbar}
        modelControl={
          <>
            <Show when={host}>
              <PluginSlot at="composer.model.before" input={{}} />
            </Show>
            <Show when={!product() || trouble()}>
              <ComposerModelControl
                loading={props.model.model.loading}
                preview={!!props.model.model.preview}
                paid={props.model.model.paid}
                title={language.t("command.model.choose")}
                keybind={command.keybindParts("model.choose")}
                model={props.model.model.selection}
                label={modelLabel()}
                onClose={props.model.restoreFocus}
                onUnpaidClick={openUnpaid}
              />
            </Show>
          </>
        }
      />
      <Show when={!props.readOnly && props.model.mode() === "normal" && planNote()}>
        <PlanNote on={!!planning()?.on} />
      </Show>
      <Show when={!props.readOnly && props.model.slashDisabledReason}>
        {(reason) => (
          <div role="status" class="text-sm text-v2-text-text-base">
            {reason()}
          </div>
        )}
      </Show>
    </div>
  )
}

function ComposerModelControl(props: {
  loading: boolean
  preview: boolean
  paid: boolean
  title: string
  keybind: string[]
  model: ComposerModel["model"]["selection"]
  label: ComposerModelLabel
  onClose: () => void
  onUnpaidClick: () => void
}) {
  // A preview paints the chip in its resting state, and the loaded names replace it in place.
  const shouldAnimate = createMemo<boolean>((previous) => previous ?? (props.loading && !props.preview))
  const mobile = createMediaQuery("(max-width: 639px)")
  const dialog = useDialog()

  const open = (detail: number) => {
    if (!props.paid) return props.onUnpaidClick()
    // A pointer open keeps focus in the composer, so the dialog returns it to the caret. A keyboard open
    // (a click with no pointer presses) returns focus to this trigger instead of moving it to the editor.
    void dialog.show(() => <DialogSelectModel model={props.model} />, detail === 0 ? undefined : props.onClose)
  }

  // A previewed chip is visible before the catalog loads, so a click on it opens the dialog once loading finishes,
  // unless the user moved on first.
  const [chip, setChip] = createSignal(createModelChipState())
  const pending = createMemo(() => selectModelChipPending(chip()))
  let timer: ReturnType<typeof setTimeout> | undefined
  let trigger: HTMLButtonElement | undefined

  const dispatch = (event: ModelChipEvent) => {
    const next = transitionModelChip(chip(), event)
    setChip(next.state)
    next.effects.forEach((effect) => {
      if (effect.type === "open") return open(effect.detail)
      clearTimeout(timer)

      if (effect.type === "timer.start")
        timer = setTimeout(() => dispatch({ type: "timed-out", attempt: effect.attempt }), effect.delayMs)
    })
  }

  createEffect(() => {
    if (!props.loading) untrack(() => dispatch({ type: "loaded", mobile: mobile(), dialogOpen: !!dialog.active }))
  })

  createEffect(() => {
    if (mobile() || dialog.active) untrack(() => dispatch({ type: "cancelled" }))
  })

  // Any other press, key or window switch means the user moved on, so the late catalog must not pop the dialog.
  createEffect(() => {
    if (!pending()) return
    const cancel = () => dispatch({ type: "cancelled" })
    makeEventListener(
      document,
      "pointerdown",
      (event) => {
        if (!(event.target instanceof Node && trigger?.contains(event.target))) cancel()
      },
      { capture: true },
    )
    makeEventListener(document, "keydown", cancel, { capture: true })
    makeEventListener(window, "blur", cancel)
  })

  onCleanup(() => dispatch({ type: "disposed" }))

  const content = () => (
    <>
      <span class="flex min-w-0 whitespace-nowrap leading-4">
        <Show when={props.label.provider}>
          {(name) => (
            <>
              <bdi class="min-w-0 shrink-[2] truncate text-v2-text-text-faint">{name()}</bdi>
              <Slash />
              <span class="sr-only">{" / "}</span>
            </>
          )}
        </Show>
        <bdi class="min-w-0 truncate">{props.label.model}</bdi>
      </span>
      <span class="-ml-0.5 -mr-1 flex shrink-0">
        <Icon name="chevron-down" />
      </span>
    </>
  )

  return (
    <Show when={!props.loading || props.preview}>
      <Tooltip
        inactive={mobile()}
        placement="top"
        value={
          <>
            {props.title}
            <Keybind keys={props.keybind} variant="neutral" />
          </>
        }
      >
        {/* While loading, the drawer would open on a catalog that isn't there yet, so the inert chip stands in. */}
        <Show
          when={mobile() && !props.loading}
          fallback={
            <Button
              ref={trigger}
              data-action="composer-model"
              data-control-type="dialog"
              variant="ghost-muted"
              size="normal"
              class="min-w-0 max-w-[60cqw] justify-start ![font-weight:440]"
              classList={{ "animate-in fade-in": shouldAnimate() }}
              style={{ height: "28px" }}
              aria-busy={pending() || undefined}
              onMouseDown={(event: MouseEvent) => event.preventDefault()}
              onClick={(event: MouseEvent) =>
                dispatch({
                  type: "clicked",
                  detail: event.detail,
                  loading: props.loading,
                  mobile: mobile(),
                  dialogOpen: !!dialog.active,
                })
              }
            >
              {content()}
            </Button>
          }
        >
          <ModelSelectorDrawer
            model={props.model}
            unpaid={!props.paid}
            trigger={(triggerProps) => (
              <Button
                {...triggerProps}
                variant="ghost-muted"
                size="normal"
                style={{ height: "28px" }}
                class="min-w-0 max-w-[60cqw] justify-start ![font-weight:440]"
                classList={{ "animate-in fade-in": shouldAnimate() }}
                data-action="composer-model"
                data-control-type="drawer"
              >
                {content()}
              </Button>
            )}
            onClose={props.onClose}
          />
        </Show>
      </Tooltip>
    </Show>
  )
}
