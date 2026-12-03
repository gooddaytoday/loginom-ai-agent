import type { Buffer } from "node:buffer"
import type { BigIntStats } from "node:fs"

export type InventoriedResource = { sha256: string; stats: BigIntStats; direct: boolean; manifestBytes?: Buffer }

export function verifyResources(
  root: string,
  options?: {
    nodeVersion?: string
    nodePath?: string
    manifestHash?: string
    inventory?: ReadonlyMap<string, InventoriedResource>
    signal?: AbortSignal
    cachePath?: string
    cacheVersion?: string
    forceHash?: boolean
    requireCache?: boolean
  },
): Promise<{
  manifest: {
    browser: string
    browserSha256?: unknown
    files: { path: string; sha256: string }[]
    actionManifestSha256?: string
  }
  nodePath: string
  browserPath: string
  browserRoot: string
  browserHash: string
  manifestHash: string
  verification: { mode: string; hashedFiles: number; cachedFiles: number }
}>
