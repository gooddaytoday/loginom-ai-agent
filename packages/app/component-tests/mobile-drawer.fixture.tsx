import { DialogProvider, useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { LanguageProvider } from "../src/runtime/i18n/language"
import { MobileDrawer, MobileDrawerContent, MobileDrawerLabel } from "../src/shell/mobile-drawer"

// A form dialog opened from the phone drawer, like «New project» in the built-in navigation. Creating closes the drawer
// first, as opening the created project does, and the form only once the drawer has slid out.
export function mountDrawerDialog() {
  const host = document.createElement("div")
  document.body.replaceChildren(host)

  function Fixture() {
    const dialog = useDialog()
    const [open, setOpen] = createSignal(false)
    const [present, setPresent] = createSignal(false)
    let closeForm = false

    const create = () => {
      if (!present()) return dialog.close()
      closeForm = true
      setOpen(false)
    }

    const form = () => (
      <Dialog>
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <input aria-label="Project name" />
        </DialogBody>
        <DialogFooter>
          <button type="button" onClick={create}>
            Create
          </button>
        </DialogFooter>
      </Dialog>
    )

    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open navigation
        </button>
        <MobileDrawer
          open={open()}
          onOpenChange={setOpen}
          side="left"
          onContentPresentChange={(value) => {
            setPresent(value)

            if (value || !closeForm) return
            closeForm = false
            dialog.close()
          }}
        >
          <MobileDrawerContent>
            <MobileDrawerLabel>Navigation</MobileDrawerLabel>
            <button type="button" onClick={() => dialog.show(form)}>
              New project
            </button>
          </MobileDrawerContent>
        </MobileDrawer>
      </>
    )
  }

  render(
    () => (
      <LanguageProvider locale="en">
        <DialogProvider>
          <Fixture />
        </DialogProvider>
      </LanguageProvider>
    ),
    host,
  )
}
