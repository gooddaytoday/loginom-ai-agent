import { readFile } from "node:fs/promises"
import { basename } from "node:path"
import { extractPackageBytes } from "./extract-bytes"

export { extractPackageBytes, extractPackageVariables, type PackageStructure } from "./extract-bytes"

export async function extractPackage(path: string) {
  return extractPackageBytes(basename(path), await readFile(path))
}
