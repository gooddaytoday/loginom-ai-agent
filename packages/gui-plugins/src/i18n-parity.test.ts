import { expect, test } from "bun:test"

// Product and protocol names, syntax, and language-neutral formats.
const sharedText = {
  btw: ["tab.title"],
  details: ["mcp"],
  file: [
    "open.app.vscode",
    "open.app.cursor",
    "open.app.zed",
    "open.app.textmate",
    "open.app.antigravity",
    "open.app.iterm2",
    "open.app.ghostty",
    "open.app.warp",
    "open.app.xcode",
    "open.app.androidStudio",
    "open.app.powershell",
    "open.app.sublimeText",
    "open.finder",
  ],
  "loginom-gui": [
    "catalog.tier.loginom",
    "component.javascript",
    "component.python",
    "diagnostics.go.loginom",
    "diagnostics.loginom",
    "docs.docx",
    "docs.md",
    "docs.pdf",
    "facts.from",
    "facts.to",
    "failure.withAttempt",
    "failure.withReason",
    "failure.withReasonAndAttempt",
    "graph.detail.endpoints",
    "loginom",
    "output.count",
    "permissionTitle",
    "title",
    "windows.menu",
  ],
  ssh: ["label", "placeholder"],
  wsl: ["server.label"],
} satisfies Record<string, readonly string[]>

const sharedByPlugin = new Map(Object.entries(sharedText))

const catalogs = new Bun.Glob("*/i18n/en.ts").scanSync({ cwd: import.meta.dir })

for (const path of catalogs) {
  const plugin = path.split("/")[0]
  test(`${plugin} has Russian copy for every English message`, async () => {
    const { default: en }: { default: Record<string, string> } = await import(`./${path}`)
    const russianPath = `./${plugin}/i18n/ru.ts`

    const { default: ru }: { default: Record<string, string> } = (await Bun.file(
      new URL(russianPath, import.meta.url),
    ).exists())
      ? await import(russianPath)
      : { default: {} }

    expect(Object.keys(en).filter((key) => !ru[key])).toEqual([])
    expect(Object.keys(en).filter((key) => ru[key] === en[key]).sort()).toEqual(
      [...(sharedByPlugin.get(plugin) ?? [])].sort(),
    )
  })
}
