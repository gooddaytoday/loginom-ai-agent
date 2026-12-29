import type { Page } from "@playwright/test"
import { loginomProductPlugin } from "./loginom-settings"
import { draftHref, project, provider, sessionHref } from "./app"
import { mockWorkspace, type WorkspaceInput } from "./workspace"

const root = "C:/Loginom/Loginom AI Agent"

export const sales = { id: "proj_sales", name: "Продажи", directory: `${root}/Проекты/Продажи` }

export const stock = { id: "proj_stock", name: "Склад", directory: `${root}/Проекты/Склад` }

const loose = { id: "proj_loose", name: "Разбор", directory: `${root}/Без проекта/2026-12-20 Разбор` }

export const conversations = {
  sales: { id: "ses_sales", title: "Отчёт по регионам", projectID: sales.id, directory: sales.directory },
  stock: { id: "ses_stock", title: "Остатки на складе", projectID: stock.id, directory: stock.directory },
  loose: { id: "ses_loose", title: "Разбор файла", projectID: loose.id, directory: loose.directory },
}

/** An unsent draft the window restores, on the app's own server unless `server` says otherwise. */
export function restoredDraft(draftID: string, directory: string, server = "sidecar") {
  return {
    path: draftHref(draftID),
    seed: {
      storage: {
        "opencode.window.settings-wsl-test.dat:tabs": [{ type: "draft", draftID, server, directory }],
      },
    },
  }
}

/**
 * The product's window with two projects and one conversation without a project, opened on `path`: by default the
 * conversation of the project «Продажи». Pass `projects: []` for a person who has no projects yet; `window` adds
 * parameters of the fixture page `settings-wsl.html`, such as the state of the updater. That page is a Windows window;
 * `mac` opens the one that is a Mac's.
 */
export async function openLoginomProjects(
  page: Page,
  input: Partial<WorkspaceInput> & { path?: string; used?: string[]; window?: Record<string, string>; mac?: boolean } = {},
) {
  const { path, used, seed, window, mac, ...rest } = input
  const listed = [sales, stock].map((item) => project({ ...item, vcs: undefined }))

  const workspace = await mockWorkspace(page, {
    name: loose.name,
    directory: loose.directory,
    project: { id: loose.id, vcs: undefined, experimental: { hidden: true } },
    provider: provider({ id: "sol", name: "Sol", variants: { low: {}, high: {} } }),
    plugins: [loginomProductPlugin],
    sessions: Object.values(conversations),
    projects: [...listed, project({ ...loose, vcs: undefined, experimental: { hidden: true } })],
    seed: {
      locale: "ru",
      usedProjects: { local: used ?? [sales.id, stock.id] },
      ...seed,
      storage: { "opencode.e2e.loginom-navigation": "1", "opencode.e2e.loginom-composer": "1", ...seed?.storage },
    },
    ...rest,
  })

  await page.goto(
    `/e2e/utils/${mac ? "windows-menu" : "settings-wsl"}.html?${new URLSearchParams({
      ...(mac && { os: "macos" }),
      server: workspace.server,
      mode: "ready",
      locale: "ru",
      path: path ?? sessionHref(conversations.sales.id, "sidecar"),
      ...window,
    })}`,
  )

  return { ...workspace, sidebar: page.getByRole("navigation", { name: "Навигация по разговорам" }) }
}
