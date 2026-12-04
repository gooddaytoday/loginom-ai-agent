import Drawer from "@corvu/drawer"
import type { ParentProps } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import "./mobile-drawer.css"

export function MobileDrawer(
  props: ParentProps<{
    open: boolean
    onOpenChange: (open: boolean) => void
    onContentPresentChange?: (present: boolean) => void
    initialFocus?: () => HTMLElement | undefined
    returnFocus?: () => HTMLElement | undefined
    onFinalFocus?: (event: Event) => void
    closeOnOutsideFocus?: boolean
    side?: "bottom" | "left"
  }>,
) {
  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      onContentPresentChange={props.onContentPresentChange}
      side={props.side ?? "bottom"}
      initialFocusEl={props.initialFocus?.()}
      onInitialFocus={(event) => {
        // A nested menu may have restored focus while the drawer's fallback focus was queued.
        const content = event.currentTarget
        if (content instanceof HTMLElement && content.contains(content.ownerDocument.activeElement)) {
          event.preventDefault()
        }
      }}
      finalFocusEl={props.returnFocus?.()}
      onFinalFocus={(event) => {
        const content = event.currentTarget

        // Deferred focus restoration can steal focus from a layer that opened during the exit animation.
        if (
          content instanceof HTMLElement &&
          content.ownerDocument.querySelector(
            '[data-slot="mobile-drawer-content"][data-open]:not([data-closing]), [data-dialog-layer] [role="dialog"][data-expanded], dialog:modal',
          )
        ) {
          event.preventDefault()
        }

        props.onFinalFocus?.(event)
      }}
      closeOnOutsideFocus={props.closeOnOutsideFocus}
      // The overlay already covers the page, so only Kobalte blocks pointer input on the body. Each library restores the
      // body value it saw first: a dialog opened from the drawer that closed after it would bring the drawer's block back.
      noOutsidePointerEvents={false}
    >
      {props.children}
    </Drawer>
  )
}

export const MobileDrawerTrigger = Drawer.Trigger

export function MobileDrawerContent(props: ParentProps) {
  const language = useLanguage()

  return (
    <Drawer.Portal forceMount>
      <Drawer.Overlay data-slot="mobile-drawer-overlay" />
      <Drawer.Content forceMount data-slot="mobile-drawer-content" dir={language.direction()}>
        <div data-slot="mobile-drawer-handle" aria-hidden="true">
          <span />
        </div>
        {props.children}
      </Drawer.Content>
    </Drawer.Portal>
  )
}

export const MobileDrawerLabel = Drawer.Label

export const MobileDrawerClose = Drawer.Close
