import type { OpenCodeClient } from "@opencode/client/promise"
import type { Plugin } from "@opencode/plugin/gui"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { lazy, onCleanup, Suspense } from "solid-js"
import type definition from "./index"

const ModelServer = lazy(() => import("./model-server"))

type Input = {
  readonly client: OpenCodeClient
  readonly directory?: string
  /** The connected server to change; without it the dialog connects a new one. */
  readonly provider?: string
  /** The administrator's server: the dialog asks only for its key. */
  readonly keyOnly?: boolean
}

/** Opens the form of a model server from any page and answers whether a person saved it. */
export function openModelServer(ctx: Parameters<Plugin.Setup<typeof definition>>[0], input: Input) {
  const saved = Promise.withResolvers<boolean>()

  ctx.dialogs.open((dialog) => {
    onCleanup(() => saved.resolve(false))

    return (
      <Dialog
        fit
        containerClass="!max-w-[calc(100vw-32px)]"
        class="[&_[data-slot=dialog-header]]:!px-5"
      >
        <DialogHeader>
          <DialogTitle>
            {ctx.t(
              input.keyOnly ? "modelServerKeyTitle" : input.provider ? "modelServerEditTitle" : "modelServerTitle",
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Suspense>
            <ModelServer
              client={input.client}
              location={input.directory ? { directory: input.directory } : undefined}
              provider={input.provider}
              keyOnly={input.keyOnly}
              onConnected={async () => {
                saved.resolve(true)
                dialog.close()
              }}
            />
          </Suspense>
        </DialogBody>
      </Dialog>
    )
  })

  return saved.promise
}
