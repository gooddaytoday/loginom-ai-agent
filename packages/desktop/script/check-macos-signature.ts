#!/usr/bin/env bun
import { $ } from "bun"
import { cp, mkdir, mkdtemp } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Product } from "@loginom-ai-agent/product"
import { macSigning } from "../scripts/release/mac-signing"
import { verifyMacApplicationSignature } from "../scripts/release/verify-macos"
import { resolveChannel } from "./utils"
import { verifyResources } from "../../loginom-runtime/src/resources.mjs"

// Check the signature, seal and staged resource hashes. The temporary Keychain probe checks the helper's current identity.
if (process.platform !== "darwin") throw Error("MACOS_REQUIRED")
const app = process.argv[2] && resolve(process.argv[2])
if (!app?.endsWith(".app")) throw Error("Required: <path to the .app>")
const resources = join(app, "Contents/Resources/loginom")

const signing = macSigning()
await verifyMacApplicationSignature(app, signing, Product.channels[resolveChannel()])
console.log(signing.status === "none" ? signing.note : "signing: developer-id")

const pins = await Bun.file(resolve(import.meta.dir, "../../product/loginom-release.json")).json()
await verifyResources(resources, {
  nodePath: join(resources, "bin/node"),
  nodeVersion: pins.nodeVersion,
  forceHash: true,
})
console.log("resource-manifest: every file matches after signing")

const account = randomBytes(32).toString("hex")
const helper = async (binary: string, operation: string) => {
  const child = Bun.spawn([binary], { stdin: new Blob([`${operation} ${account}`]), stdout: "pipe", stderr: "ignore" })
  const value = await new Response(child.stdout).text()
  return { code: await child.exited, value }
}
const installed = join(await mkdtemp(join(tmpdir(), "loginom-keychain-sign-")), "bin")
await mkdir(installed)
const binary = join(installed, "loginom-keychain")
await cp(join(resources, "bin/loginom-keychain"), binary)
const created = await helper(binary, "create")
if (created.code !== 0 || !created.value) throw Error("KEYCHAIN_CREATE_FAILED")

// codesign -d prints its details on stderr.
const cdhash = async () => {
  const child = Bun.spawn(["/usr/bin/codesign", "-d", "--verbose=4", binary], { stdout: "ignore", stderr: "pipe" })
  return (await new Response(child.stderr).text()).match(/CDHash=(\w+)/)?.[1]
}
const read = async () => {
  const result = await helper(binary, "read")
  return result.code === 0 && result.value === created.value
}
// Control: reading right after the write. If this fails, the runner's Keychain is the problem, not the signature.
if (!(await read())) throw Error("KEYCHAIN_CONTROL_READ_FAILED")
const before = await cdhash()
console.log(`keychain helper: control read ok, cdhash ${before}`)

if (signing.status === "developer-id") process.exit(0)

// Same code and the identifier build-keychain.ts uses: ad-hoc signing is deterministic, so the hash must not change
// and the entry must stay readable. Only a changed hash is a real loss of access.
await $`/usr/bin/codesign --force --sign - --timestamp=none --identifier com.loginom.aiagent.cli.keychain ${binary}`
const same = await cdhash()
console.log(`keychain helper: cdhash after the same re-sign ${same}`)
if (same !== before) throw Error("KEYCHAIN_RESIGN_NOT_DETERMINISTIC")
if (!(await read())) throw Error("KEYCHAIN_READ_AFTER_RESIGN_FAILED")
console.log("keychain helper: entry readable after a re-sign with an unchanged hash")

// A rebuilt helper has another code directory hash (here: hardened runtime flag). Report only: 0.4 never proved access
// after a changed ad-hoc signature (macos.md), and Developer ID (stage G) is the fix if the entry is lost.
await $`/usr/bin/codesign --force --sign - --timestamp=none --identifier com.loginom.aiagent.cli.keychain --options runtime ${binary}`
const changed = await cdhash()
console.log(
  `keychain helper: cdhash after a changed signature ${changed}; entry ${(await read()) ? "readable" : "NOT readable (informational)"}`,
)
