import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { promisify } from "node:util"
import { Product } from "@loginom-ai-agent/product"

export async function assertCliVersion(binary: string, version: string) {
  const { stdout } = await promisify(execFile)(resolve(binary), ["--version"], { timeout: 30_000, windowsHide: true })
  const expected = `${Product.cliExecutable} v${version}`
  if (stdout.trim() !== expected)
    throw new Error(`CLI version mismatch in ${binary}: expected ${expected}, got ${stdout.trim()}`)
}
