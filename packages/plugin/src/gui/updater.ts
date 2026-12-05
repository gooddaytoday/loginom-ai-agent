import { Schema } from "effect"
import { Ipc } from "./core.js"

const settings = {
  network: Schema.optionalKey(Schema.Literals(["online", "intranet", "device"])),
  managed: Schema.optionalKey(Schema.Boolean),
  delivery: Schema.optionalKey(Schema.Literals(["automatic", "manual"])),
  publicNotes: Schema.optionalKey(Schema.Boolean),
}

/**
 * The updater's state, the same in every window.
 * Desktop also reports the effective network, whether the feed is managed, the installer delivery method and access to public notes.
 * - `disabled`: checks and installs are blocked. The reason is device-only mode, an administrator setting, invalid policy or an unavailable updater.
 * - `idle`: no check has run yet.
 * - `checking`: a check is running.
 * - `downloading`: `version` is downloading.
 * - `ready`: `version` is staged; `install` restarts into it.
 * - `download-required`: `version` needs a manual installation; `download` saves its installer.
 * - `up-to-date`: the last check found nothing newer.
 * - `installing`: `version` is installing.
 * - `error`: the last check or download failed with `message`.
 */
export const UpdaterState = Schema.Union([
  Schema.Struct({
    ...settings,
    status: Schema.Literal("disabled"),
    reason: Schema.optionalKey(Schema.Literals(["device", "policy", "invalid", "unavailable"])),
  }),
  Schema.Struct({ ...settings, status: Schema.Literal("idle") }),
  Schema.Struct({ ...settings, status: Schema.Literal("checking") }),
  Schema.Struct({ ...settings, status: Schema.Literal("downloading"), version: Schema.String }),
  Schema.Struct({ ...settings, status: Schema.Literal("ready"), version: Schema.String }),
  Schema.Struct({ ...settings, status: Schema.Literal("download-required"), version: Schema.String }),
  Schema.Struct({ ...settings, status: Schema.Literal("up-to-date") }),
  Schema.Struct({ ...settings, status: Schema.Literal("installing"), version: Schema.String }),
  Schema.Struct({ ...settings, status: Schema.Literal("error"), message: Schema.String }),
])

/** The updater's state; see `UpdaterState`. */
export type UpdaterState = typeof UpdaterState.Type

/** The desktop app updater. Its state is app-wide; every window receives the same value. */
export const Updater = Ipc.define({
  id: "updater",
  state: UpdaterState,
  methods: {
    check: { output: UpdaterState },
    /** Restarts into a staged update, or shows native confirmation for a currently offered manual installer. */
    install: {},
    /** Saves the verified installer for the version the user confirmed, or fails if the offer changed. */
    download: { input: Schema.Struct({ version: Schema.String }) },
  },
  events: {
    /** The app menu asks the focused window to check with in-app feedback. */
    check: Schema.Null,
  },
})
