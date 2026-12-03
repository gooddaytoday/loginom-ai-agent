export const actionCardFocusClass = "focus:outline-2 focus:outline-offset-[-2px] focus:outline-v2-border-border-focus"

export function focusElement(element: HTMLElement | null | undefined) {
  if (!element?.isConnected) return false
  element.focus({ preventScroll: true })

  return element.ownerDocument.activeElement === element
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
