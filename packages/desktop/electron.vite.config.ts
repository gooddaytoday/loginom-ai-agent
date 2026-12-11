import { sentryVitePlugin } from "@sentry/vite-plugin"
import { defineConfig } from "electron-vite"
import appPlugin from "@opencode-ai/app/vite"
import * as fs from "node:fs/promises"
import { execFileSync } from "node:child_process"
import { createPublicKey } from "node:crypto"

const LOGINOM_AI_AGENT_SERVER_DIST = "../opencode/dist/node"

// Fixture trust is a build input, never a runtime override. Release CI cannot opt in.
const updateTestKey = (() => {
  if (
    process.env.LOGINOM_AI_AGENT_UPDATE_TEST_BUILD !== "1" ||
    process.env.GITHUB_WORKFLOW === "release" ||
    process.env.GITHUB_WORKFLOW_REF?.includes("/.github/workflows/release.yml@")
  )
    return null
  const pem = process.env.LOGINOM_AI_AGENT_UPDATE_TEST_PUBLIC_KEY
  if (!pem?.startsWith("-----BEGIN PUBLIC KEY-----") || createPublicKey(pem).asymmetricKeyType !== "ed25519")
    throw Error("LOGINOM_UPDATE_TEST_PUBLIC_KEY_INVALID")
  return pem
})()

// Capture provenance at build time, never from the user's working directory.
const source = (() => {
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: import.meta.dirname,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim()
    // electron-vite creates this untracked ESM loader while evaluating us.
    const dirty = git("status", "--porcelain", "--untracked-files=all")
      .split("\n")
      .some((line) => line && !/^\?\? "?(?:.*\/)?electron\.vite\.config\.\d+\.mjs"?$/.test(line))
    return { sha: git("rev-parse", "HEAD"), dirty }
  } catch {
    return { sha: null, dirty: null }
  }
})()

const channel = (() => {
  const raw = process.env.LOGINOM_AI_AGENT_CHANNEL
  if (raw === "dev" || raw === "beta" || raw === "prod") return raw
  if (raw === "latest") return "prod"
  if (raw === undefined) return "dev"
  throw Error("LOGINOM_AGENT_CHANNEL_INVALID")
})()

const nodePtyPkg = `@lydell/node-pty-${process.platform}-${process.arch}`

const sentry =
  process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT
    ? sentryVitePlugin({
        authToken: process.env.SENTRY_AUTH_TOKEN,
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        telemetry: false,
        release: {
          name: process.env.SENTRY_RELEASE ?? process.env.VITE_SENTRY_RELEASE,
        },
        sourcemaps: {
          assets: "./out/renderer/**",
          filesToDeleteAfterUpload: "./out/renderer/**/*.map",
        },
      })
    : false

export default defineConfig({
  main: {
    define: {
      LOGINOM_AI_AGENT_UPDATE_TEST_PUBLIC_KEY: JSON.stringify(updateTestKey),
      LOGINOM_AI_AGENT_UPDATE_GITHUB_API: JSON.stringify(
        process.env.LOGINOM_AI_AGENT_UPDATE_GITHUB_API?.trim() || null,
      ),
      LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD: JSON.stringify(
        process.env.LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD?.trim() || null,
      ),
      LOGINOM_AI_AGENT_UPDATE_FEED: JSON.stringify(process.env.LOGINOM_AI_AGENT_UPDATE_FEED?.trim() || null),
      "import.meta.env.LOGINOM_AI_AGENT_CHANNEL": JSON.stringify(channel),
      "import.meta.env.LOGINOM_AI_AGENT_SOURCE_SHA": JSON.stringify(source.sha),
      "import.meta.env.LOGINOM_AI_AGENT_SOURCE_DIRTY": JSON.stringify(source.dirty),
      // Release builds bake browser recovery; packaged mode is still required at runtime.
      "import.meta.env.LOGINOM_AI_AGENT_BROWSER_RECOVERY": JSON.stringify(
        process.env.LOGINOM_AI_AGENT_BROWSER_RECOVERY === "1",
      ),
    },
    build: {
      rollupOptions: {
        input: { index: "src/main/index.ts", sidecar: "src/main/sidecar.ts" },
        // Keep this identical to electron-vite's Node 20.11+ shim. Its regex insertion can
        // corrupt bundled TypeScript, while a Rollup banner places the shim safely.
        output: {
          banner: `
// -- CommonJS Shims --
import __cjs_mod__ from 'node:module';
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
const require = __cjs_mod__.createRequire(import.meta.url);
`,
        },
      },
      externalizeDeps: {
        include: [nodePtyPkg],
        exclude: [
          "@loginom-ai-agent/product",
          "@opencode-ai/schema",
          "@loginom-ai-agent/loginom-host",
          "@loginom-ai-agent/dashboard",
        ],
      },
    },
    plugins: [
      {
        name: "loginom-ai-agent:node-pty-narrower",
        enforce: "pre",
        resolveId(s) {
          if (s === "@lydell/node-pty") return nodePtyPkg
        },
      },
      {
        name: "loginom-ai-agent:virtual-server-module",
        enforce: "pre",
        resolveId(id) {
          if (id === "virtual:loginom-ai-agent-server") return this.resolve(`${LOGINOM_AI_AGENT_SERVER_DIST}/node.js`)
        },
      },
      {
        name: "loginom-ai-agent:copy-server-assets",
        async writeBundle() {
          for (const l of await fs.readdir(LOGINOM_AI_AGENT_SERVER_DIST)) {
            if (!l.endsWith(".wasm")) continue
            await fs.writeFile(`./out/main/chunks/${l}`, await fs.readFile(`${LOGINOM_AI_AGENT_SERVER_DIST}/${l}`))
          }
        },
      },
    ],
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: "src/preload/index.ts" },
        output: {
          format: "cjs",
          entryFileNames: "[name].js",
        },
      },
    },
  },
  renderer: {
    plugins: [appPlugin, sentry],
    publicDir: "../../../app/public",
    root: "src/renderer",
    build: {
      sourcemap: true,
      rollupOptions: {
        input: {
          main: "src/renderer/index.html",
        },
      },
    },
  },
})
