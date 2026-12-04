#!/usr/bin/env bun

import { parseArgs } from "node:util"
import { appendFile } from "node:fs/promises"
import path from "node:path"
import type semver from "semver"

type Semver = typeof semver

const args = parseArgs({
  args: process.argv.slice(2),
  options: {
    bump: { type: "string" },
    version: { type: "string" },
    check: { type: "boolean" },
    tag: { type: "string" },
  },
  strict: true,
}).values
if ([args.bump, args.version, args.check].filter(Boolean).length !== 1 || (args.tag !== undefined && !args.check))
  throw new Error("Provide --bump patch|minor|major, --version X.Y.Z[-pre.N], or --check [--tag vX.Y.Z]")

const root = path.resolve(import.meta.dir, "..")
const rootFile = Bun.file(path.join(root, "package.json"))
const desktopFile = Bun.file(path.join(root, "packages/desktop/package.json"))
const lockFile = Bun.file(path.join(root, "bun.lock"))
const [pkg, desktop, lock] = await Promise.all([rootFile.json(), desktopFile.json(), lockFile.text()])
const current = pkg.version

if (args.check) {
  if (typeof current !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(current))
    throw new Error(`Invalid release version ${JSON.stringify(current)}; expected X.Y.Z`)
  if (desktop.version !== current || syncLockVersion(lock, "packages/desktop", current) !== lock)
    throw new Error("Release version mismatch between package.json, packages/desktop/package.json and bun.lock")
  if (args.tag !== undefined && args.tag !== `v${current}`)
    throw new Error(`Tag ${JSON.stringify(args.tag)} does not match release version ${current}`)
  console.log(current)
  await writeOutput(current)
} else {
  const { default: semver } = await import("semver")
  const next = args.version ? requireVersion(args.version, semver) : bumpVersion(current, args.bump, semver)
  const nextLock = syncLockVersion(lock, "packages/desktop", next)
  for (const [file, manifest] of [[rootFile, pkg], [desktopFile, desktop]]) {
    manifest.version = next
    // Both manifests are 2-space JSON with a trailing newline.
    await Bun.write(file, JSON.stringify(manifest, null, 2) + "\n")
  }
  await Bun.write(lockFile, nextLock)
  console.log(`${current} -> ${next} (package.json, packages/desktop/package.json, bun.lock)`)
  await writeOutput(next)
}

async function writeOutput(version: string) {
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\n`)
}

function requireVersion(input: string, semver: Semver) {
  const parsed = semver.parse(input)
  if (!parsed) throw new Error(`Invalid version ${JSON.stringify(input)}; expected X.Y.Z[-pre.N]`)
  // Build metadata is not part of a release identity and breaks tag and artifact names.
  if (parsed.build.length) throw new Error(`Version ${JSON.stringify(input)} must not carry build metadata`)
  return parsed.version
}

function bumpVersion(version: string, bump: string | undefined, semver: Semver) {
  if (bump !== "patch" && bump !== "minor" && bump !== "major") throw new Error(`Unknown bump ${JSON.stringify(bump)}`)
  const next = semver.inc(version, bump)
  if (!next) throw new Error(`Cannot bump ${JSON.stringify(version)} from package.json`)
  return next
}

function syncLockVersion(lock: string, workspace: string, version: string) {
  const start = lock.indexOf(`\n    ${JSON.stringify(workspace)}: {\n`)
  if (start === -1) throw new Error(`bun.lock has no workspace entry for ${workspace}`)
  const end = lock.indexOf("\n    },", start)
  if (end === -1) throw new Error(`bun.lock entry for ${workspace} is not terminated`)
  const block = lock.slice(start, end)
  const line = /^ {6}"version": "[^"]*",$/m
  if (!line.test(block)) throw new Error(`bun.lock entry for ${workspace} has no version`)
  return lock.slice(0, start) + block.replace(line, `      "version": ${JSON.stringify(version)},`) + lock.slice(end)
}
