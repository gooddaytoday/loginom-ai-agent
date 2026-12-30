import {
  type Accessor,
  createContext,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  type Owner,
  type ParentProps,
  runWithOwner,
  untrack,
  useContext,
  type JSX,
  startTransition,
  For,
} from "solid-js"
import { Dialog as Kobalte } from "@kobalte/core/dialog"
import { makeEventListener } from "@solid-primitives/event-listener"
import { uuid } from "@opencode/util/uuid"
import { focusElement, focusFallbacks } from "../actions/focus"
import {
  createDialogStackState,
  selectLayerClosing,
  selectLayerIndex,
  selectLayerModal,
  selectTopDialog,
  transitionDialogStack,
  type DialogStackEffect,
  type DialogStackEvent,
} from "./dialog-machine"

type DialogElement = () => JSX.Element

export type FocusReturn = { element: HTMLElement; visible: boolean; fallbacks: HTMLElement[]; range?: Range }

/** What an open mounts: its content, the owner it renders under, and who hears that it closed. */
type DialogRequest = { element: DialogElement; owner: Owner; onClose?: () => void }

type Layer = {
  attempt: number
  order: number
  lowerOverlays: WeakSet<Element>
  node: JSX.Element
  owner: Owner
  onClose?: () => void
  dispose: () => void
  ref: () => HTMLDivElement | undefined
}

const Context = createContext<ReturnType<typeof init>>()

type OpenStack = { layer: () => Layer | undefined; escape: () => void }

const openStacks = new Set<OpenStack>()

const handledEscapes = new WeakSet<KeyboardEvent>()

const escapeWithOpenOverlay = new WeakMap<KeyboardEvent, Layer>()

const ESCAPE_OVERLAY = '[data-kb-top-layer], [role="dialog"]'

function hasOpenOverlayAbove(layer: Layer, root: HTMLElement) {
  const dialog = root.querySelector('[role="dialog"]')

  return Array.from(document.querySelectorAll(`:is(${ESCAPE_OVERLAY})[data-expanded]`)).some((overlay) => {
    if (overlay === dialog || layer.lowerOverlays.has(overlay)) return false
    const owner = overlay.closest("[data-dialog-layer]")

    return !owner || owner === root
  })
}

function topStack() {
  let top: OpenStack | undefined
  let order = 0

  for (const stack of openStacks) {
    const candidate = stack.layer()?.order ?? 0

    if (candidate <= order) continue
    top = stack
    order = candidate
  }

  return top
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.isComposing || handledEscapes.has(event)) return

  const top = topStack()
  const layer = top?.layer()

  if (!top || !layer) return

  if (event.defaultPrevented && escapeWithOpenOverlay.get(event) === layer) return

  const path = event.composedPath()
  const ownsEscape = path.some((target) => target instanceof Element && target.hasAttribute("data-owns-escape"))

  if (event.defaultPrevented || ownsEscape) {
    const root = layer.ref()

    if (root && path.includes(root)) return

    // A portal opened above the dialog gets first refusal. An older portal can still hold focus during autofocus.
    const insideAnotherDialog = path.some(
      (target) => target instanceof Element && target.hasAttribute("data-dialog-layer"),
    )

    const above = path.some(
      (target) => target instanceof Element && target.matches(ESCAPE_OVERLAY) && !layer.lowerOverlays.has(target),
    )

    if (!insideAnotherDialog && above) return
  }

  handledEscapes.add(event)
  event.preventDefault()
  top.escape()
}

function onLayerEscape(event: KeyboardEvent) {
  // Kobalte calls this in document bubbling only when its top dismissable layer is a dialog.
  onKeyDown(event)
  // The dialog stack owns dismissals, including dialogs that opt out of Escape.
  event.preventDefault()
}

let layerOrder = 0

// Lets the dialog rendered in a layer opt out of closing on a backdrop click, or ask for a longer exit animation. A
// contained layer also says which element holds it, so presses outside that element leave the dialog open.
const LayerContext = createContext<{
  readonly id: string
  /** This layer's mount, which a `close()` from inside it targets. */
  readonly attempt: number
  /** True from the moment this dialog starts closing, through its exit animation. */
  readonly closing: Accessor<boolean>
  setBackdropDismiss: (value: boolean) => void
  setEscapeDismiss: (value: boolean) => void
  onEscapeKeyDown: (event: KeyboardEvent) => void
  setExitDuration: (ms: number) => void
  container?: HTMLElement
}>()

export function useDialogLayer() {
  return useContext(LayerContext)
}

function init(container: () => HTMLElement | undefined) {
  const [machine, setMachine] = createSignal(createDialogStackState<FocusReturn>())
  const [layers, setLayers] = createSignal<Layer[]>([])
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  let focusFallback: HTMLElement | undefined
  // Events an effect raises synchronously (a dialog closing as it renders or disposes) wait behind it.
  const queue: DialogStackEvent<FocusReturn, DialogRequest>[] = []

  const dispatch = (event: DialogStackEvent<FocusReturn, DialogRequest>) => {
    queue.push(event)

    if (queue.length === 1) untrack(drain)
  }

  const drain = () => {
    const event = queue[0]

    if (!event) return

    try {
      const prev = machine()
      const next = transitionDialogStack(prev, event)
      const escapeFocus = event.type === "escape" ? document.activeElement : undefined

      // Committed before the effects, so a closing layer's Kobalte dialog has closed by the time focus returns. A reader
      // of the state or an effect that throws must not stop the queue or skip the other effects.
      if (next.state !== prev) isolate(() => setMachine(next.state))
      next.effects.forEach((effect) => isolate(() => run(effect, escapeFocus)))
    } finally {
      queue.shift()
      drain()
    }
  }

  const topLayer = () => layers().find((layer) => layer.attempt === selectTopDialog(machine())?.attempt)
  const stack: OpenStack = { layer: topLayer, escape: () => dispatch({ type: "escape" }) }

  const topDialogElement = () => topLayer()?.ref()?.querySelector<HTMLElement>('[role="dialog"]')

  const run = (effect: DialogStackEffect<FocusReturn, DialogRequest>, escapeFocus?: Element | null) => {
    if (effect.type === "mount") return mount(effect)

    if (effect.type === "discard") return void (effect.notify && effect.request.onClose?.())

    if (effect.type === "timer.start") {
      clearTimeout(timers.get(effect.attempt))
      timers.set(
        effect.attempt,
        setTimeout(() => dispatch({ type: "exit.completed", attempt: effect.attempt }), effect.delayMs),
      )

      return
    }

    if (effect.type === "timer.stop") {
      clearTimeout(timers.get(effect.attempt))
      timers.delete(effect.attempt)

      return
    }

    const layer = layers().find((item) => item.attempt === effect.attempt)

    if (effect.type === "notify.close") return layer?.onClose?.()

    if (effect.type === "focus.return") {
      const ref = layer?.ref()
      const fallback = focusFallback ?? container()

      const restore = () =>
        returnFocus(effect.focus, ref, [topDialogElement(), ...(effect.focus?.fallbacks ?? []), fallback], escapeFocus)

      // A close inside a reactive update unmounts the dialog, and its focus trap, only when the update ends.
      if (ref?.contains(document.activeElement)) return queueMicrotask(restore)

      return restore()
    }

    timers.delete(effect.attempt)
    setLayers((items) => items.filter((item) => item.attempt !== effect.attempt))

    if (effect.notify) isolate(() => layer?.onClose?.())
    layer?.dispose()
  }

  onCleanup(() => dispatch({ type: "disposed" }))

  const open = createMemo(() => !!selectTopDialog(machine()))

  createEffect(() => {
    if (!open()) return

    openStacks.add(stack)
    onCleanup(() => openStacks.delete(stack))
    // A dismissable popup can close on document and disappear before window sees Escape, even with focus on body.
    // Remember open overlays here and leave dismissal to the bubbling handlers.
    makeEventListener(
      document,
      "keydown",
      (event) => {
        if (event.key !== "Escape" || event.isComposing || topStack() !== stack) return
        const layer = topLayer()
        const root = layer?.ref()

        if (layer && root && hasOpenOverlayAbove(layer, root)) escapeWithOpenOverlay.set(event, layer)
      },
      { capture: true },
    )
    makeEventListener(window, "keydown", (event) => onKeyDown(event))

    let focusFrame: number | undefined

    const restoreModalFocus = () => {
      if (focusFrame !== undefined) return

      // Let the browser and portaled controls finish moving focus before repairing a lost focus.
      focusFrame = requestAnimationFrame(() => {
        focusFrame = undefined

        if (container() || document.activeElement !== document.body || !document.hasFocus() || topStack() !== stack) return

        topDialogElement()?.focus({ preventScroll: true })
      })
    }

    makeEventListener(window, "focus", restoreModalFocus)
    makeEventListener(document, "focusout", (event) => {
      if (event.relatedTarget || !(event.target instanceof Element)) return

      // Nested focus scopes restore their own trigger after close, including content rendered in a portal.
      const content = topDialogElement()

      if (!content || event.target.closest('[role="dialog"]') !== content) return

      if (event.target.closest("[data-kb-top-layer]")) return
      restoreModalFocus()
    })
    onCleanup(() => {
      if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    })
  })

  const mount = (effect: Extract<DialogStackEffect<FocusReturn, DialogRequest>, { type: "mount" }>) => {
    const attempt = effect.attempt
    const order = ++layerOrder
    const lowerOverlays = new WeakSet(document.querySelectorAll(ESCAPE_OVERLAY))
    const zIndex = () => String(50 + selectLayerIndex(machine(), attempt) * 10)
    // A function, not an inline `&&`: the compiler wraps an inline condition in a memo on every read of the prop, and
    // Kobalte reads it outside any owner, from outside-pointer handlers and while the closing dialog unmounts.
    const modal = () => selectLayerModal(machine(), attempt, !!container())
    let ref: HTMLDivElement | undefined
    let dispose = () => {}

    const node = runWithOwner(effect.request.owner, () =>
      createRoot((d: () => void) => {
        dispose = d
        const closing = createMemo(() => selectLayerClosing(machine(), attempt))

        return (
          <Kobalte
            modal={modal()}
            open={!closing()}
            onOpenChange={(open: boolean) => {
              if (!open) dispatch({ type: "layer.dismiss", attempt })
            }}
          >
            <Kobalte.Portal mount={container()}>
              <Kobalte.Overlay
                data-component="dialog-overlay"
                style={{ "z-index": zIndex() }}
                onClick={() => dispatch({ type: "backdrop.click", attempt })}
              />
              <div
                ref={ref}
                data-dialog-layer={selectLayerIndex(machine(), attempt)}
                style={{
                  position: "fixed",
                  inset: "0",
                  "z-index": zIndex(),
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "center",
                  "pointer-events": "none",
                }}
              >
                <LayerContext.Provider
                  value={{
                    id: effect.id,
                    attempt,
                    closing,
                    setBackdropDismiss: (enabled) => dispatch({ type: "layer.backdrop-dismiss", attempt, enabled }),
                    setEscapeDismiss: (enabled) => dispatch({ type: "layer.escape-dismiss", attempt, enabled }),
                    onEscapeKeyDown: onLayerEscape,
                    setExitDuration: (exitMs) => dispatch({ type: "layer.exit-duration", attempt, exitMs }),
                    container: container(),
                  }}
                >
                  {effect.request.element()}
                </LayerContext.Provider>
              </div>
            </Kobalte.Portal>
          </Kobalte>
        )
      }),
    )

    setLayers((items) => [
      ...items,
      {
        attempt,
        order,
        lowerOverlays,
        node,
        owner: effect.request.owner,
        onClose: effect.request.onClose,
        dispose,
        ref: () => ref,
      },
    ])
  }

  return {
    dispatch,
    setFocusFallback(element: HTMLElement) {
      focusFallback = element

      return () => {
        if (focusFallback === element) focusFallback = undefined
      }
    },
    active: () => selectTopDialog(machine()),
    /** Stacked dialogs inherit context from the top open dialog. Closing layers only animate out. */
    base: () => layers().find((layer) => layer.attempt === selectTopDialog(machine())?.attempt)?.owner,
    open: (mode: "show" | "push", request: DialogRequest, id: string | undefined, aborted: boolean) =>
      dispatch({ type: "open", mode, id: id ?? uuid(), aborted, focus: captureFocus(), request }),
    layers,
  }
}

/** Runs a dialog callback so its throw is reported without stopping the caller's cleanup. */
function isolate(fn: () => void) {
  void Promise.try(fn).catch((cause: unknown) => console.error("[dialog]", cause))
}

/** Remembers the focused element and, in editable content, the caret, which focusing alone does not restore. */
function captureFocus(): FocusReturn | undefined {
  const element = document.activeElement

  if (!(element instanceof HTMLElement) || element === document.body) return
  const selection = document.getSelection()
  // Closing with Escape counts as keyboard use, so Chromium would ring a control the pointer had focused.
  const visible = element.matches(":focus-visible")
  const fallbacks = focusFallbacks(element)

  if (!element.isContentEditable || !selection?.rangeCount || !element.contains(selection.anchorNode)) {
    return { element, visible, fallbacks }
  }

  return { element, visible, fallbacks, range: selection.getRangeAt(0).cloneRange() }
}

/** Kobalte only returns focus to a dialog trigger, and these dialogs open without one. */
function returnFocus(
  focus: FocusReturn | undefined,
  layer: HTMLElement | undefined,
  fallbacks: readonly (HTMLElement | null | undefined)[],
  escapeFocus?: Element | null,
) {
  const active = document.activeElement
  const opener = focus?.element

  // An onClose callback can intentionally move focus away from the closed dialog.
  if (active && active !== opener && active !== document.body && active !== escapeFocus && !layer?.contains(active))
    return

  if (!focus || !focusElement(focus.element, { focusVisible: focus.visible })) {
    fallbacks.some((fallback) => focusElement(fallback))

    return
  }

  if (!focus.range || !focus.element.contains(focus.range.commonAncestorContainer)) return

  const selection = document.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(focus.range)
}

/**
 * `container` keeps the dialogs inside one element, as a component preview does: they render in it, non-modal, and the
 * page around it stays usable. The element must be a containing block for fixed positioning (e.g. `contain: layout`).
 */
export function DialogProvider(props: ParentProps<{ container?: HTMLElement }>) {
  const ctx = init(() => props.container)

  return (
    <Context.Provider value={ctx}>
      {props.children}
      <div data-component="dialog-stack">
        <For each={ctx.layers()}>{(item) => item.node}</For>
      </div>
    </Context.Provider>
  )
}

export function useDialog() {
  const ctx = useContext(Context)
  const layer = useContext(LayerContext)
  const owner = getOwner()

  if (!owner) {
    throw new Error("useDialog must be used within a DialogProvider")
  }

  if (!ctx) {
    throw new Error("useDialog must be used within a DialogProvider")
  }

  return {
    /** Fallback when no focused opener can be restored. Register it for the lifetime of the surface. */
    setFocusFallback: ctx.setFocusFallback,
    /** The top dialog that is open. One that has started closing no longer counts, though it waits to be disposed. */
    get active() {
      return ctx.active()
    },
    /** Inside a dialog, true from the moment that dialog starts closing; outside every dialog, false. */
    get closing() {
      return layer?.closing() ?? false
    },
    /**
     * id lets the caller close this dialog later rather than whichever is on top. Opening is deferred; once
     * signal aborts, the open neither mounts nor replaces anything and onClose runs as for a replaced dialog.
     */
    show(element: DialogElement, onClose?: () => void, id?: string, signal?: AbortSignal) {
      const base = ctx.base() ?? owner

      return startTransition(() => ctx.open("show", { element, owner: base, onClose }, id, !!signal?.aborted))
    },
    push(element: DialogElement, onClose?: () => void, id?: string, signal?: AbortSignal) {
      const base = ctx.base() ?? owner

      return startTransition(() => ctx.open("push", { element, owner: base, onClose }, id, !!signal?.aborted))
    },
    /**
     * Programmatic close. With an id it closes that dialog at once. Without one, called inside a dialog, it closes that
     * dialog, or the dialog that replaced it through `show`, and nothing once it is gone; outside every dialog it closes
     * the top one. Either way one at a time, so a double click closes one dialog.
     */
    close(id?: string) {
      ctx.dispatch({ type: "close", id, layer: layer?.attempt })
    },
    /** Dismisses the top open dialog, as Escape does; with an id, only while that dialog is on top. */
    dismiss(id?: string) {
      ctx.dispatch({ type: "dismiss", id })
    },
  }
}
