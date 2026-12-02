import { desktopScheme } from "@loginom-ai-agent/product"
import { join } from "node:path"
import { minify } from "terser"

const result = await Bun.build({
  entrypoints: [join(import.meta.dirname, "../src/entry.ts")],
  outdir: join(import.meta.dirname, "../dist"),
  naming: "server.mjs",
  target: "node",
  format: "esm",
  packages: "bundle",
})
if (!result.success) throw new AggregateError(result.logs, "Could not build dashboard service")

const shell = await Bun.build({
  entrypoints: [join(import.meta.dirname, "../src/shell/index.ts")],
  naming: "shell.js",
  define: {
    DESKTOP_SCHEMES: JSON.stringify({
      prod: desktopScheme("prod", "win32"),
      beta: desktopScheme("beta", "win32"),
      dev: desktopScheme("dev", "win32"),
    }),
  },
  target: "browser",
  format: "iife",
  minify: true,
})
const [bundle] = shell.outputs
if (!shell.success || !bundle) throw new AggregateError(shell.logs, "Could not build dashboard shell")

// The standalone script is injected into Studio and has a fixed transfer-size budget.
const compressed = await minify(await bundle.text())
if (!compressed.code) throw Error("Could not minify dashboard shell")
await Bun.write(join(import.meta.dirname, "../dist/shell.js"), compressed.code)

await Bun.write(join(import.meta.dirname, "../template/src/loginom.ts"), Bun.file(join(import.meta.dirname, "../src/sdk/loginom.ts")))

const draft = await Bun.build({
  entrypoints: [join(import.meta.dirname, "../src/draft/page.ts")],
  outdir: join(import.meta.dirname, "../dist"),
  naming: "draft.js",
  target: "browser",
  format: "iife",
  minify: true,
})
if (!draft.success) throw new AggregateError(draft.logs, "Could not build dashboard draft page")
