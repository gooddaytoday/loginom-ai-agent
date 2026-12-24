import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { doors } from "./network-doors"

// Loginom AI Agent, closed contour: every file that can open a connection or start a program by itself is listed in
// `network-doors.ts` with what guards it. A new file fails here until somebody decides how the contour closes it.
const packages = [
  "ai",
  "cli",
  "client",
  "codemode",
  "core",
  "dashboard",
  "desktop",
  "gui-plugins",
  "loginom-agent",
  "loginom-host",
  "loginom-runtime",
  "plugin",
  "plugin-browser",
  "product",
  "server",
  "tui",
  "util",
]
const door = new RegExp(
  [
    String.raw`(?<![.\w#])fetch\(`,
    String.raw`globalThis\.fetch\(`,
    String.raw`new (?:WebSocket|NodeWebSocket|EventSource|XMLHttpRequest)\(`,
    String.raw`sendBeacon\(`,
    String.raw`(?:from|import\(|require\() ?["'](?:node:)?(?:http|https|http2|net|tls|dgram|dns|dns/promises|child_process)["']`,
    String.raw`(?:from|import\() ?["'](?:undici|ws|open|bun-pty|google-auth-library)["'/]`,
    String.raw`(?:from|import\() ?["'](?:@lydell/node-pty|@npmcli/arborist|@opentunnel/|@aws-sdk/|@anthropic-ai/claude-agent-sdk)`,
    String.raw`Bun\.(?:spawn|spawnSync|connect|listen|udpSocket)\(`,
    String.raw`session\.(?:defaultSession|fromPartition)`,
    String.raw`openExternal\(`,
    String.raw`net\.(?:request|fetch)\(`,
    String.raw`utilityProcess`,
    String.raw`\.launch(?:PersistentContext|Server)\(`,
    String.raw`chromium\.launch\(`,
  ].join("|"),
)

export function hasDoor(source: string) {
  return source.split("\n").some((line) => door.test(line) && !/^\s*(?:\/\/|\*|\/\*)/.test(line) && !/^import type /.test(line))
}

const root = path.join(import.meta.dir, "../../..")
// Files not added to git yet count too: the test has to fail before the commit.
const listing = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "packages"], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 1 << 29,
})
const files = listing.split("\n").filter(
  (file) =>
    existsSync(path.join(root, file)) &&
    packages.some((name) => file.startsWith(`packages/${name}/src/`) || file.startsWith(`packages/${name}/client/`)) &&
    /\.(?:ts|tsx|mjs|js)$/.test(file) &&
    !/\.(?:test|spec|fixture|stories)\.|\/(?:test|fixtures?|generated)\//.test(file),
)

test("every direct way out is known, and the list names nothing that is gone", () => {
  const found = files.filter((file) => hasDoor(readFileSync(path.join(root, file), "utf8")))
  expect(found.toSorted()).toEqual(Object.values(doors).flat().toSorted())
})

test.each([
  'const answer = await fetch("https://new.example")',
  "  return globalThis.fetch(url)",
  'import { request } from "node:https"',
  "const socket = new WebSocket(url)",
  'const { spawn } = await import("node:child_process")',
  "void shell.openExternal(url)",
  'session.fromPartition("x")',
  "import net from 'node:net'",
  "const context = await browser.launchPersistentContext(profile, options)",
  'const { fromNodeProviderChain } = await import("@aws-sdk/credential-providers")',
])("a file with `%s` is a door", (line) => {
  expect(hasDoor(line)).toBe(true)
})

test.each(["yield* git.fetch(repository)", "// fetch(url) used to be here", 'import type { Server } from "node:http"'])(
  "`%s` is not",
  (line) => {
    expect(hasDoor(line)).toBe(false)
  },
)
