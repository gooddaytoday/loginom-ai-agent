export function packageCopyJournal(stateDir: string, connection: { url: string; username: string }, chat: string): string
type Copy = { original: string; path: string; version?: string; discarded?: boolean }
type Version = { original?: string; hash: string; undone?: boolean; replacement?: unknown }
export function replacementSource(copy: Copy): string | undefined
export function replacementCard(
  state: { copy?: Copy; versions?: Readonly<Record<string, Version>> },
  sourcePath?: string,
): { originalPath: string; sourcePath: string; version?: Version } | undefined
export function replacementFingerprint(input: {
  originalPath: string
  copyPath: string
  originalHash: string
  copyHash: string
}): string
