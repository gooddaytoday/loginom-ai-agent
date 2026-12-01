type ConnectionIdentity = { url: string; username: string }
type CopyWriteRequest =
  | { action: "begin"; originalPath: unknown }
  | { action: "discard" | "save-version" }
  | { action: "undo-save"; path: string }
  | { action: "replace-original"; sourcePath: string }
  | { action: "restore-previous"; backupPath: string }

export function packageCopyScope(connection: ConnectionIdentity): string
export function packageCopyJournal(stateDir: string, connection: ConnectionIdentity, chat: string): string
export function readPackageCopyJournal(file: string): Promise<unknown>
export function packageCopyPaths(state: unknown, request: CopyWriteRequest): unknown[]
