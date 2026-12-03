#!/usr/bin/env bun
import { $ } from "bun"
import { cp, mkdir, readdir, rm } from "node:fs/promises"
import path from "node:path"
import { Product } from "@loginom-ai-agent/product"
import { getConfig } from "../electron-builder.config"
import { getCurrentCli, resolveChannel } from "./utils"

// Packages the built app (out/) for LOGINOM_AI_AGENT_TARGET into dist/desktop at the repository root, unsigned except macOS (ad-hoc):
// macOS: ad-hoc signed DMG and ZIP, and the .app as a tarball. Windows: the unpacked app in app/, or with LOGINOM_AI_AGENT_DESKTOP_APP, the NSIS
// installer around that app. Linux: AppImage, deb and rpm. Native signing, when configured, runs before feed assembly.
const dir = path.resolve(import.meta.dir, "..")

const out = path.resolve(dir, "../../dist/desktop")

const cli = getCurrentCli()

const os =
  new Map([
    ["darwin", "mac"],
    ["win32", "win"],
  ]).get(cli.os) ?? "linux"

const app = process.env.LOGINOM_AI_AGENT_DESKTOP_APP

const flags = [`--${os}`, `--${cli.cpu}`, "--publish", "never", "--config", "electron-builder.config.ts"]

process.chdir(dir)

await rm("dist", { recursive: true, force: true })

await rm(out, { recursive: true, force: true })

await mkdir(out, { recursive: true })

if (app) {
  // The installer uses the channel's icons; the rest of the app is already built and signed.
  await $`bun ./script/copy-icons.ts ${resolveChannel()}`
  await $`bunx electron-builder ${flags} --prepackaged ${app}`
  await copyUpdateAssets((file) => file.endsWith(".exe"))
}

if (!app && os === "linux") {
  await $`bunx electron-builder ${flags}`
  await copyUpdateAssets((file) => /\.(AppImage|deb|rpm)$/.test(file))
}

if (!app && os === "mac") {
  // Ad-hoc signature as in 0.4: electron-builder signs the app but skips the staged resources (`mac.signIgnore`), so
  // their resource-manifest hashes stay valid. CSC_LINK opts into electron-builder's Developer ID path.
  const signing = process.env.CSC_LINK ? ["-c.forceCodeSigning=true", "-c.dmg.sign=true"] : ["-c.mac.identity=-", "-c.dmg.sign=false"]
  await $`bunx electron-builder ${flags} ${signing}`
  const parent = path.join("dist", cli.cpu === "arm64" ? "mac-arm64" : "mac")
  const bundles = (await readdir(parent)).filter((file) => file.endsWith(".app"))

  if (bundles.length !== 1) throw new Error(`Expected one .app bundle in ${parent}, found ${bundles.join(", ")}`)
  const files = (await readdir("dist")).filter((file) => /\.(dmg|zip)$/.test(file))
  if (files.length !== 2) throw new Error(`Expected one dmg and one zip in dist, found ${files.join(", ")}`)
  await copyUpdateAssets((file) => /\.(dmg|zip)$/.test(file))
  await $`tar -cf ${path.join(out, `${Product.slug}-mac-${cli.cpu}.app.tar`)} -C ${parent} ${bundles[0]}`
}

if (!app && os === "win") {
  await $`bunx electron-builder ${flags} --dir`
  const unpacked = path.join("dist", cli.cpu === "arm64" ? "win-arm64-unpacked" : "win-unpacked")
  await writeUpdateConfig(path.join(unpacked, "resources"))
  await cp(unpacked, path.join(out, "app"), { recursive: true })
}

async function copyUpdateAssets(installer: (file: string) => boolean) {
  const files = (await readdir("dist")).filter(
    (file) =>
      installer(file) ||
      (file.endsWith(".blockmap") && installer(file.slice(0, -".blockmap".length))) ||
      /^latest(?:-linux|-mac)?\.yml$/.test(file),
  )
  await Promise.all(files.map((file) => cp(path.join("dist", file), path.join(out, file))))
}

// electron-builder writes resources/app-update.yml only for dmg, zip and nsis targets, not for --dir builds.
// Keep electron-updater's cache aligned with the NSIS installer built from this config.
async function writeUpdateConfig(resources: string) {
  const config = getConfig()
  const publish = config.publish
  const cache: string = config.extraMetadata.updaterCacheDirName
  await Bun.write(
    path.join(resources, "app-update.yml"),
    [
      `provider: ${publish.provider}`,
      `url: ${publish.url}`,
      `channel: ${publish.channel}`,
      `updaterCacheDirName: '${cache}'`,
    ].join("\n") + "\n",
  )
}
