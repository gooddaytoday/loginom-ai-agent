// Runs in the packaged renderer via CDP. An error page can mount #root and the service can still answer.
export function workingScreen(restoring = false) {
  /** @param {Element} element */
  const visible = (element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getClientRects().length > 0

  const overlay = document.querySelector('[data-component="startup-overlay"]')

  if (overlay && visible(overlay)) return false

  const controls = ['[data-component="composer-editor"][contenteditable="true"]']

  // A restored tab can open on the catalog or another page with no composer.
  if (restoring) controls.push('nav > button[aria-current="page"]:enabled', '[data-slot="mobile-tabs-trigger"]:enabled')

  return Array.from(document.querySelectorAll(controls.join(","))).some(visible)
}
