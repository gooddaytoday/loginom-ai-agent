type ConnectionIdentity = { url: string; username: string }
type CopyWriteRequest =
  | { action: "begin"; originalPath: unknown }
  | { action: "save-version" }
  | { action: "discard"; revision: string }
  | { action: "undo-save"; path: string; recordID: string }
  | { action: "replace-original"; sourcePath: string }
  | { action: "restore-previous"; backupPath: string }

export function packageCopyScope(connection: ConnectionIdentity): string
export function packageCopyJournal(stateDir: string, connection: ConnectionIdentity, chat: string): string
export function readPackageCopyJournal(file: string): Promise<unknown>
export function copyRecordID(path: string, record: { recordID?: string; hash: string; review?: string }): string
export function copyRevision(copy: { revision?: string; original: string; path: string }): string
export function packageCopyPaths(state: unknown, request: CopyWriteRequest): unknown[]
