import { compose, type Entry } from "@opencode/plugin/gui/host"
import type { Snapshot } from "@loginom-ai-agent/product/network-mode"
import context from "./context"
import btw from "./btw"
import debug from "./debug"
import terminal from "./terminal"
import file from "./file"
import review from "./review"
import details from "./details"
import browser from "./browser"
import pairing from "./pairing"
import updater from "./updater"
import ssh from "./ssh"
import wsl from "./wsl"
import microsoftOffice from "./microsoft-office"
import sources from "./sources"
import goal from "./goal"
import loginom from "./loginom-gui"

/** Built-in plugins with their main entries, by id. Lists every built-in so their ids stay reserved. */
export const builtins = compose({
  context,
  btw,
  debug: { ...debug, mainEntry: () => import("./debug/main") },
  terminal,
  file,
  review,
  details,
  browser: { ...browser, mainEntry: () => import("./browser/main") },
  pairing: { ...pairing, mainEntry: () => import("./pairing/main") },
  updater,
  ssh: { ...ssh, mainEntry: () => import("./ssh/main") },
  wsl: { ...wsl, mainEntry: () => import("./wsl-main") },
  "microsoft-office": microsoftOffice,
  sources,
  goal,
  "loginom-gui": { ...loginom, mainEntry: () => import("./loginom-gui/main") },
})

/** Attach the updater main entry with the host’s live network policy reader. */
export function withUpdaterNetwork(network: (signal: AbortSignal) => Promise<Snapshot>) {
  return builtins.map((entry): Entry => {
    if (entry.id !== "updater") return entry

    return {
      ...entry,
      mainEntry: async () => {
        const { setup } = await import("./updater/main")

        return { default: (ctx) => setup(ctx, network) }
      },
    }
  })
}

export function withWslProxy(entries: readonly Entry[], systemProxyEnabled: () => boolean) {
  return entries.map((entry): Entry => {
    if (entry.id !== "wsl" || !entry.mainEntry) return entry

    return {
      ...entry,
      mainEntry: async () => {
        const { loginomWslMain } = await import("./wsl-main")

        return { default: loginomWslMain(systemProxyEnabled) }
      },
    }
  })
}
