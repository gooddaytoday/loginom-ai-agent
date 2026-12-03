import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import type { CustomMacSign } from "app-builder-lib"
import { sign } from "app-builder-lib/out/codeSign/macCodeSign"
import { verifyResources } from "../../loginom-runtime/src/resources.mjs"
import { resourceInventory } from "../../loginom-runtime/src/resource-inventory.mjs"
import pins from "../../product/loginom-release.json"

export const signMac: CustomMacSign = async (options) => {
  if (!options.identity || !options.keychain) throw Error("Developer ID certificate import failed")
  const resources = join(options.app, "Contents/Resources/loginom")
  const manifest = join(resources, "resource-manifest.json")
  await verifyResources(resources, {
    nodePath: join(resources, "bin/node"),
    nodeVersion: pins.nodeVersion,
    forceHash: true,
  })

  await sign({
    ...options,
    optionsForFile(file) {
      const config = options.optionsForFile?.(file) ?? {}
      if (file !== join(resources, "bin/loginom-keychain")) return config
      return {
        ...config,
        additionalArguments: [...(config.additionalArguments ?? []), "--preserve-metadata=identifier"],
      }
    },
  })
  // Nested signing changes executable bytes and adds bundle seals. Rebuild the inventory and seal it in the outer app.
  const metadata = JSON.parse(await readFile(manifest, "utf8"))
  await writeFile(manifest, JSON.stringify({ ...metadata, files: await resourceInventory(resources) }, null, 2) + "\n")
  await promisify(execFile)("/usr/bin/codesign", [
    "--force",
    "--sign",
    options.identity,
    "--keychain",
    options.keychain,
    "--timestamp",
    "--options",
    "runtime",
    "--preserve-metadata=identifier,entitlements,requirements",
    options.app,
  ])
}
