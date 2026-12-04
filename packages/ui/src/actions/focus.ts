import { onCleanup } from "solid-js"

export const actionCardFocusClass = "focus:outline-2 focus:outline-offset-[-2px] focus:outline-v2-border-border-focus"

const unmounting = new WeakSet<HTMLElement>()

export function focusElement(element: HTMLElement | null | undefined, options?: FocusOptions) {
  if (!element?.isConnected || unmounting.has(element)) return false
  element.focus({ preventScroll: true, ...options })

  return element.ownerDocument.activeElement === element
}

export function focusFallbacks(element: HTMLElement) {
  const fallbacks: HTMLElement[] = []

  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.hasAttribute("data-focus-fallback")) fallbacks.push(parent)
  }

  return fallbacks
}

/** Call from the ref of a subtree that may disappear while one of its controls has focus. */
export function preserveFocusOnUnmount(element: HTMLElement) {
  unmounting.delete(element)

  onCleanup(() => {
    unmounting.add(element)

    if (element.contains(element.ownerDocument.activeElement))
      focusFallbacks(element).some((fallback) => focusElement(fallback))
  })
}

/** Move focus before an action disables or removes its control. Settle only if the user is still on the card. */
export function holdActionFocus(card: HTMLElement | undefined, opener?: HTMLButtonElement) {
  if (!card) return () => {}

  const { activeElement, body } = card.ownerDocument

  if ((activeElement !== body && !card.contains(activeElement)) || !focusElement(card)) return () => {}

  return () => {
    if (card.ownerDocument.activeElement !== card) return

    if (opener && card.contains(opener) && !opener.matches(":disabled") && focusElement(opener)) return

    focusElement(card.querySelector<HTMLElement>("[data-primary-action]:not(:disabled)"))
  }
}
