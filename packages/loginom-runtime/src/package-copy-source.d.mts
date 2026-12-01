type ConnectionIdentity = { url: string; username: string }
type CopyWriteRequest =
  | { action: "begin"; originalPath: unknown }
  | { action: "discard" | "save-version" | "check-save" }
  | { action: "undo-save"; path: string; recordID: string }
  | { action: "replace-original"; sourcePath: string; recordID?: string }
  | { action: "restore-previous"; backupPath: string; recordID: string }

export function packageCopyScope(connection: ConnectionIdentity): string
export function packageCopyJournal(stateDir: string, connection: ConnectionIdentity, chat: string): string
export function readPackageCopyJournal(file: string): Promise<unknown>
export function packageCopyPaths(state: unknown, request: CopyWriteRequest): unknown[]
export function legacyCopyTarget(state: unknown, request: CopyWriteRequest): boolean
export function readPackageCopyStatus(file: string, card: { copyPath: string; revision: string }): Promise<unknown>
export function replacementSource(copy: { path: string; version?: string; discarded?: boolean }): string | undefined
export function replacementFingerprint(input: {
  originalPath: string
  copyPath: string
  originalHash: string
  copyHash: string
  reviewID?: string
}): string
