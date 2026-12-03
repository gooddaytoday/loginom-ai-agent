import { Button } from "@opencode/ui/button"
import { Dialog, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { showToast, toaster } from "@opencode/ui/toast"
import type { DialogHandle, IpcClient, SetupContext } from "@opencode/plugin/gui"
import type { Updater } from "@opencode/plugin/gui/updater"
import type definition from "./index"
import { updateErrorKey } from "./action"

type Client = IpcClient<typeof Updater.spec>

type Context = SetupContext<typeof definition>

/**
 * Restarts into the staged update, or confirms a manual installer download.
 */
export function install(ctx: Context, client: Client) {
  const state = client.state()

  if (state?.status === "download-required") return confirmDownload(ctx, client, state.version)

  return client.install().catch((cause: unknown) => requestFailed(ctx, cause))
}

function confirmDownload(ctx: Context, client: Client, version: string) {
  ctx.dialogs.open(
    (dialog) => (
      <DialogManualDownload
        ctx={ctx}
        dialog={dialog}
        version={version}
        download={() => client.download({ version }).catch((cause: unknown) => requestFailed(ctx, cause))}
      />
    ),
    { replace: true },
  )

  return Promise.resolve()
}

export async function check(ctx: Context, client: Client) {
  const checking = showToast({ variant: "loading", title: ctx.t("action.checking") })

  const state = await client
    .check({ signal: ctx.signal })
    .catch((cause: unknown) => requestFailed(ctx, cause))
    .finally(() => toaster.dismiss(checking))

  if (!state || ctx.signal.aborted) return

  // Every settled check says what happened; only an install already underway stays quiet.
  switch (state.status) {
    case "download-required":
      return confirmDownload(ctx, client, state.version)
    case "up-to-date":
      return void showToast({
        variant: "success",
        icon: () => <Icon name="circle-check" />,
        title: ctx.t("toast.latest.title"),
        description: ctx.t("toast.latest.description", { version: ctx.app.version }),
      })
    case "ready":
      return void showToast({
        title: ctx.t("dialog.ready.title"),
        description: ctx.t("dialog.ready.message", { version: state.version }),
        persistent: true,
        actions: [
          { label: ctx.t("dialog.restart"), variant: "primary", onClick: () => void install(ctx, client) },
          { label: ctx.t("dialog.later"), variant: "secondary", onClick: "dismiss" },
        ],
      })
    case "disabled":
      return void showToast({
        title: ctx.t("common.requestFailed"),
        description: ctx.t(`check.blocked.${state.reason ?? "unavailable"}`),
      })
    case "error":
      return void showToast({
        title: ctx.t("common.requestFailed"),
        description: ctx.t(updateErrorKey(state.message)),
      })
  }
}

function requestFailed(ctx: Context, cause: unknown) {
  if (ctx.signal.aborted) return

  showToast({
    title: ctx.t("common.requestFailed"),
    description: ctx.t(updateErrorKey(cause instanceof Error ? cause.message : undefined)),
  })
}

function DialogManualDownload(props: {
  ctx: Context
  dialog: DialogHandle
  version: string
  download: () => Promise<void>
}) {
  const ctx = props.ctx

  const download = () => {
    props.dialog.close()
    void props.download()
  }

  return (
    <Dialog fit>
      <DialogHeader>
        <DialogTitleGroup
          title={ctx.t("manual.title")}
          description={ctx.t("manual.description", { version: props.version })}
        />
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="neutral" onClick={() => props.dialog.close()}>
          {ctx.t("common.cancel")}
        </Button>
        <Button type="button" variant="contrast" autofocus onClick={download}>
          {ctx.t("action.download")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
