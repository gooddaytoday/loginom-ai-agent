import { Contract, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import type { JSX } from "solid-js"

/** The view of one workspace file, for another built-in plugin's panel about that file. */
export interface FileView {
  /** Shows the file as its own tab does, without the list of files beside it. The panel loads the file. */
  readonly View: (props: { session: MountedSession; screen: SessionScreen; path: string }) => JSX.Element
}

/** The file plugin provides this. */
export const FileView = Contract.define<FileView, "file.view">("file.view")
