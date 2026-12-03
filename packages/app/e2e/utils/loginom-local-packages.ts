import { spawn } from "node:child_process"
import { once } from "node:events"
import { copyFile, mkdir, readFile, stat, utimes, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, type Page } from "@playwright/test"
import { Schema } from "effect"
import { isolatedEnv } from "../../../cli/test/fixture/environment"
import { seed, SERVER, sessionHref } from "./app"
import { mockWorkspace } from "./workspace"

const fixtures = {
  "demo.lgp": new URL("../../../loginom-host/test/fixtures/package-docs/demo.lgp", import.meta.url),
  "reference.lgp": new URL("../../../../evals/tasks/filter-active-rows/reference.lgp", import.meta.url),
}

const readServerURL = Schema.decodeUnknownSync(Schema.URLFromString)

export async function makeLocalPackage(directory: string, name: keyof typeof fixtures, filename = name) {
  await mkdir(directory, { recursive: true })
  const file = join(directory, filename)
  await copyFile(fixtures[name], file)

  return file
}

export async function makeLocalPackageReplacement(directory: string) {
  const demo = await readFile(fixtures["demo.lgp"])
  const reference = await readFile(fixtures["reference.lgp"])
  // Give the smaller ZIP a comment so both valid packages have the same size.
  const padding = reference.length - demo.length
  expect(demo.readUInt16LE(demo.length - 2)).toBe(0)
  demo.writeUInt16LE(padding, demo.length - 2)
  const file = join(directory, "demo.lgp")
  await writeFile(file, Buffer.concat([demo, Buffer.alloc(padding)]))
  const timestamp = new Date("2026-01-01T12:00:00Z")
  await utimes(file, timestamp, timestamp)

  return {
    file,
    async replace() {
      await writeFile(file, reference)
      await utimes(file, timestamp, timestamp)
      const current = await stat(file)
      expect({ size: current.size, mtimeMs: current.mtimeMs }).toEqual({
        size: reference.length,
        mtimeMs: timestamp.getTime(),
      })
    },
  }
}

export async function withLocalPackageServer(
  input: { page: Page; root: string; renderer: string; directoryName?: string },
  run: (input: { directory: string; origin: string }) => Promise<void>,
) {
  const directory = join(input.root, input.directoryName ?? "Локальные пакеты")
  const runtime = join(input.root, "run")
  await mkdir(directory, { recursive: true })
  await mkdir(runtime, { mode: 0o700 })

  const backend = fileURLToPath(new URL("./loginom-package-backend.ts", import.meta.url))

  const child = spawn("bun", [backend, input.renderer], {
    cwd: directory,
    env: isolatedEnv(input.root, { XDG_RUNTIME_DIR: runtime, USERPROFILE: input.root }),
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  })

  const exited = once(child, "exit")
  let stderr = ""
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk
  })

  try {
    const origin = await Promise.race([
      once(child, "message").then(([message]) => readServerURL(message).origin),
      exited.then(([code]) => {
        throw new Error(`Package server exited (${code})\n${stderr}`)
      }),
    ])

    await seed(input.page, { locale: "ru" })
    await input.page.goto(localPackagesUrl(origin, directory))
    await run({ directory, origin })
  } finally {
    if (child.connected) child.disconnect()
    await exited
  }
}

function localPackagesUrl(server: string, directory: string, route = "/page/loginom-gui/packages") {
  const query = new URLSearchParams({
    server,
    direction: "ltr",
    "desktop-files": process.platform === "win32" ? directory.replaceAll("\\", "/") : directory,
  })

  return new URL(`/e2e/utils/app-direction.html?${query}#${route}`, server).href
}

export async function openLocalPackages(
  page: Page,
  directory: string,
  options: { desktop?: boolean; startOnPackages?: boolean } = {},
) {
  const view = await mockWorkspace(page, {
    name: "Packages",
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
    onFileWrite: () => {},
  })

  const localDirectory = directory.replaceAll("\\", "/")
  await page.route(/\/api\/fs\/read\/(?:demo|reference)\.lgp(?:\?|$)/, async (route) => {
    const url = new URL(route.request().url())
    const location = url.searchParams.get("location[directory]")

    if (options.desktop !== false && location?.replace(/\/$/, "") !== localDirectory)
      return route.fulfill({ status: 404 })

    const content = await readFile(join(directory, basename(url.pathname))).catch(() => undefined)

    return content
      ? route.fulfill({ body: content, contentType: "application/octet-stream" })
      : route.fulfill({ status: 404 })
  })
  const session = view.sessions[0]

  if (!session) throw new Error("Missing package test session")

  const route = options.startOnPackages ? "/page/loginom-gui/packages" : sessionHref(session.id)

  if (options.desktop === false) {
    await page.goto(route)

    return
  }

  // The mock server has a separate origin in dev mode, so navigate on the renderer's origin.
  const url = new URL(localPackagesUrl(SERVER, directory, route))
  await page.goto(url.pathname + url.search + url.hash)
}

export async function openLocalPackageDiagram(page: Page, file: string) {
  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable()
  await page
    .locator('[data-action="composer-attach"], [data-action="composer-attach-file"]')
    .filter({ visible: true })
    .click()
  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("menuitem", { name: /Файл с компьютера/ }).click()
  await (await chooser).setFiles(file)
  await expect(page.getByRole("button", { name: `Убрать пакет ${basename(file)}` })).toBeVisible()
  await page.getByRole("button", { name: "Схема пакета" }).click()
  await expect(page.getByRole("heading", { name: basename(file), exact: true })).toBeVisible()
}
