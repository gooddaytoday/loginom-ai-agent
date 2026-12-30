import { describe, expect, mock, test } from "bun:test"
import { createRoot } from "solid-js"
import type { PromptProjectControls } from "./selector"

mock.module("@/runtime/i18n/language", () => ({ useLanguage: () => ({ t: (key: string) => key }) }))

const { createPromptProjectController } = await import("./selector")

describe("new session project selection", () => {
  test("shows the current project's appearance before its worktree inventory loads", () => {
    const generic = { id: "other", worktree: "/other" }

    const current = {
      id: "current",
      worktree: "/repo",
      name: "My custom name",
      icon: { override: "data:image/png;base64,AAAA" },
    }

    const controls: PromptProjectControls = {
      available: [generic, current],
      directory: "/repo/.loginom-ai-agent/worktree/feature",
      projectID: "current",
      select() {},
      add() {},
    }

    createRoot((dispose) => {
      const controller = createPromptProjectController({ controls: () => controls })
      expect(controller.selected()).toEqual(current)
      dispose()
    })
  })

  test("does not select a matching project ID from another server", () => {
    const remote = {
      id: "shared",
      worktree: "/remote",
      server: { key: "remote", name: "Remote", kind: "remote" as const },
    }
    const local = {
      id: "shared",
      worktree: "/local",
      server: { key: "sidecar", name: "hailmary", kind: "current" as const },
    }

    const controls: PromptProjectControls = {
      available: [remote, local],
      directory: "/local/feature",
      projectID: "shared",
      server: "sidecar",
      select() {},
      add() {},
    }

    createRoot((dispose) => {
      const controller = createPromptProjectController({ controls: () => controls })
      expect(controller.selected()).toEqual(local)
      dispose()
    })
  })

  test("lists every server's projects in one list: used first, then the rest, each by recent activity", () => {
    const local = { key: "sidecar", name: "hailmary", kind: "current" as const }
    const apollo = { key: "http://apollo:4096", name: "apollo", kind: "remote" as const }
    const entry = (id: string, server: typeof local | typeof apollo, active: number, used: boolean) => ({
      id,
      worktree: `/${id}`,
      server,
      used,
      time: { active },
    })

    // The same directory on two servers stays two rows.
    const controls: PromptProjectControls = {
      available: [
        entry("local-unused", local, 9, false),
        entry("local-used", local, 2, true),
        entry("opencode", local, 1, true),
        entry("apollo-unused", apollo, 5, false),
        entry("opencode", apollo, 3, true),
      ],
      directory: "/elsewhere",
      server: "sidecar",
      select() {},
      add() {},
    }

    createRoot((dispose) => {
      const controller = createPromptProjectController({ controls: () => controls })
      expect(controller.projects().map((project) => `${project.server?.name}:${project.id}`)).toEqual([
        "apollo:opencode",
        "hailmary:local-used",
        "hailmary:opencode",
        "hailmary:local-unused",
        "apollo:apollo-unused",
      ])
      dispose()
    })
  })

  test("never names another project for a draft whose folder is not found among them", () => {
    const controls: PromptProjectControls = {
      available: [{ id: "sales", worktree: "/data/sales", name: "Продажи" }],
      directory: "/data/raw-files",
      select() {},
      add() {},
    }

    createRoot((dispose) => {
      const controller = createPromptProjectController({ controls: () => controls })
      expect(controller.label(false)).toBe("raw-files")
      // A private folder and the home folder are no project at all.
      expect(controller.label(true)).toBeUndefined()
      controls.directory = "/data/sales"
      expect(controller.label(false)).toBe("Продажи")
      dispose()
    })
  })
})
