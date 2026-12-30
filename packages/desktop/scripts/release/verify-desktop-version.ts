import { join } from "node:path"
import { extractFile } from "@electron/asar"
import { Product } from "@loginom-ai-agent/product"
import { assertCliVersion } from "../../../loginom-host/script/assert-cli-version"

export async function verifyDesktopVersion(resources: string, version: string, runServiceVersion = false) {
  const pkg = JSON.parse(extractFile(join(resources, "app.asar"), "package.json").toString("utf8"))
  if (pkg.version !== version) throw Error(`Desktop package version ${pkg.version} does not match ${version}`)
  const serviceVersion = (await Bun.file(join(resources, `${Product.cliExecutable}.version`)).text()).trim()
  if (serviceVersion !== version) throw Error(`RELEASE_SERVICE_VERSION_MISMATCH: got ${serviceVersion}, expected ${version}`)
  if (runServiceVersion)
    await assertCliVersion(join(resources, Product.cliExecutable + (process.platform === "win32" ? ".exe" : "")), version)
  return { version, serviceVersion }
}
