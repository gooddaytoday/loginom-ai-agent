import { DialogProvider, useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { Menu } from "@opencode/ui/menu"
import { Popover } from "@opencode/ui/popover"
import { Select } from "@opencode/ui/select"
import { Tooltip } from "@opencode/ui/tooltip"
import { createSignal, Show } from "solid-js"
import { render } from "solid-js/web"

export function mountDialogFocus(contained = true) {
  const container = document.createElement("section")
  container.setAttribute("aria-label", "Dialog container")
  container.tabIndex = -1
  container.style.contain = "layout"
  container.style.height = "80vh"
  const outside = document.createElement("button")
  outside.textContent = "Outside"
  document.body.replaceChildren(container, outside)

  function Scene() {
    const dialog = useDialog()
    const [hasOpener, setHasOpener] = createSignal(true)

    const second = () => (
      <Dialog>
        <DialogHeader>
          <DialogTitle>Second</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <input aria-label="Second input" />
        </DialogBody>
      </Dialog>
    )

    const first = () => (
      <Dialog>
        <DialogHeader>
          <DialogTitle>First</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <button type="button" onClick={() => dialog.push(second)}>
            Open second
          </button>
          <Popover triggerAs="button" trigger="Open popover" portal>
            <button type="button">Popover action</button>
          </Popover>
          <Menu modal={false}>
            <Menu.Trigger>Open menu</Menu.Trigger>
            <Menu.Portal>
              <Menu.Content>
                <Menu.Item>Menu action</Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu>
          <Select appearance="base" placeholder="Pick a fruit" options={["Apple", "Banana"]} />
          <Tooltip value="Full label" focusWithin openDelay={0}>
            <button type="button">Short label</button>
          </Tooltip>
          <button type="button" onClick={() => setHasOpener(false)}>
            Remove opener
          </button>
        </DialogBody>
      </Dialog>
    )

    return (
      <Show when={hasOpener()}>
        <button type="button" onClick={() => dialog.show(first)}>
          Open first
        </button>
      </Show>
    )
  }

  render(
    () => (
      <DialogProvider container={contained ? container : undefined}>
        <Scene />
      </DialogProvider>
    ),
    container,
  )
}
