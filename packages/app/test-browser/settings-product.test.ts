import { expect, test } from "bun:test"
import { createRequire } from "node:module"
import { createComponent, createRoot } from "solid-js"
import { flushPersisted } from "@/runtime/persistence/persist"
import type { Platform } from "@/runtime/platform/platform"
import type { useSettings as Use } from "@/settings/model"

// The model lives in a component module, which needs Solid's compiler; see `logo-splash.test.ts`.
const solid = createRequire(createRequire(import.meta.url).resolve("vite-plugin-solid"))

const { transformSync } = solid("@babel/core")

Bun.plugin.clearAll()

Bun.plugin({
  name: "settings-solid",
  setup(build) {
    build.onLoad({ filter: /[\\/]packages[\\/][^\\/]+[\\/]src[\\/].+\.tsx$/ }, async (args) => ({
      contents: transformSync(await Bun.file(args.path).text(), {
        filename: args.path,
        presets: [solid.resolve("babel-preset-solid"), solid.resolve("@babel/preset-typescript")],
      }).code,
      loader: "js",
    }))
  },
})

const { PlatformProvider } = await import("@/runtime/platform/platform")

const { SettingsProvider, useSettings } = await import("@/settings/model")

const platform: Platform = {
  platform: "web",
  openExternal: () => {},
  restart: async () => {},
  notify: async () => {},
}

function withSettings(saved: Record<string, Record<string, unknown>>, run: (settings: ReturnType<typeof Use>) => void) {
  localStorage.setItem("settings.v3", JSON.stringify(saved))

  const mounted = createRoot((dispose) => {
    let settings: ReturnType<typeof Use> | undefined
    createComponent(PlatformProvider, {
      value: platform,
      get children() {
        return createComponent(SettingsProvider, {
          get children() {
            settings = useSettings()

            return undefined
          },
        })
      },
    })

    return { dispose, settings: settings! }
  })

  try {
    run(mounted.settings)
  } finally {
    mounted.dispose()
    flushPersisted()
    localStorage.removeItem("settings.v3")
  }
}

const unusual = {
  general: { followUpBehavior: "queue", backgroundActivity: "right", showTurnDiffs: true, timelineWidth: "wide" },
  appearance: { mono: "Comic Mono", terminal: "Comic Terminal", sans: "Comic Sans" },
  workspaces: { defaultDestination: "new", lastUsed: {} },
}

test("the product does not use what was saved for the settings it hides", () => {
  withSettings(unusual, (settings) => {
    settings.setProduct(true)
    expect(settings.general.followUpBehavior()).toBe("steer")
    expect(settings.general.backgroundActivity()).toBe("left")
    expect(settings.general.showTurnDiffs()).toBe(false)
    expect(settings.appearance.font()).toBe("")
    expect(settings.appearance.terminalFont()).toBe("")
    expect(settings.workspaces.defaultDestination()).toBe("local")
    // Settings the product still shows keep their values.
    expect(settings.general.timelineWidth()).toBe("wide")
    expect(settings.appearance.uiFont()).toBe("Comic Sans")
  })
})

test("OpenCode's own window keeps using them", () => {
  withSettings(unusual, (settings) => {
    expect(settings.general.followUpBehavior()).toBe("queue")
    expect(settings.general.backgroundActivity()).toBe("right")
    expect(settings.general.showTurnDiffs()).toBe(true)
    expect(settings.appearance.font()).toBe("Comic Mono")
    expect(settings.appearance.terminalFont()).toBe("Comic Terminal")
    expect(settings.workspaces.defaultDestination()).toBe("new")
  })
})

test("the product tells about an error whenever it tells how a turn ended", () => {
  withSettings({}, (settings) => {
    expect(settings.notifications.errors()).toBe(false)
    settings.setProduct(true)
    expect(settings.notifications.errors()).toBe(true)
  })
})

test("notifications and sounds a person turned off stay off in the product", () => {
  // The switches as versions before the merged ones saved them.
  withSettings({ notifications: { agent: false, permissions: false, questions: true, errors: true } }, (settings) => {
    settings.setProduct(true)
    expect(settings.notifications.turnFinished()).toBe(false)
    expect(settings.notifications.errors()).toBe(false)
    expect(settings.notifications.decision()).toBe(false)
  })

  const sounds = { agentEnabled: false, permissionsEnabled: false, questionsEnabled: false, errorsEnabled: false }

  withSettings({ sounds }, (settings) => {
    settings.setProduct(true)
    expect(settings.sounds.enabled()).toBe(false)
    expect(settings.sounds.interfaceEnabled()).toBe(false)
  })

  // One sound of four was off: the switch says sound is on, and that one stays silent until the switch is used.
  withSettings({ sounds: { agentEnabled: false, questions: "alert-02" } }, (settings) => {
    settings.setProduct(true)
    expect(settings.sounds.enabled()).toBe(true)
    expect(settings.sounds.agentEnabled()).toBe(false)
    settings.sounds.setEnabled(false)
    expect(settings.sounds.questionsEnabled()).toBe(false)
    settings.sounds.setEnabled(true)
    expect(settings.sounds.agentEnabled()).toBe(true)
    // The melody chosen before is kept.
    expect(settings.sounds.questions()).toBe("alert-02")
  })
})
