export function packageCopyJournal(stateDir: string, connection: { url: string; username: string }, chat: string): string
export function readPackageCopyStatus(file: string, card: { copyPath: string; revision: string }): Promise<unknown>
export function replacementSource(copy: { path: string; version?: string; discarded?: boolean }): string | undefined
export function replacementFingerprint(input: {
  originalPath: string
  copyPath: string
  originalHash: string
  copyHash: string
}): string
