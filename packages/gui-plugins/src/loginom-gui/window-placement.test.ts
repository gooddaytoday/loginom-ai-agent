import { expect, test } from "bun:test"
import { windowFeedback, windowPlacement } from "./window-placement"

const area = { x: 0, y: 0, width: 2800, height: 900 }

const restored = { x: 60, y: 80, width: 950, height: 700 }

const full = {
  app: area,
  restored,
  display: { id: 1, bounds: area, workArea: area, scaleFactor: 1 },
  others: [],
  maximized: true,
  fullscreen: false,
  minimumWidth: 480,
}

test("Show puts Loginom over the whole screen and leaves Desktop as it is", async () => {
  const plans: unknown[] = []
  let resized = false

  for (const desktop of [full, { ...full, app: restored, maximized: false }])
    expect(
      await windowPlacement().show({
        sessionID: "conversation",
        current: () => desktop,
        async place(plan) {
          plans.push(plan.browser)

          return "placed"
        },
        async resize() {
          resized = true

          return true
        },
      }),
    ).toBeUndefined()

  expect(plans).toEqual([area, area])
  expect(resized).toBe(false)
})

test("preserves both instructions when placement and focus are unavailable", () => {
  expect(windowFeedback("manual", "layout-unavailable")).toEqual({ focus: "manual", layout: "layout-unavailable" })
  expect(windowFeedback("no-window", "layout-unavailable")).toEqual({ focus: "no-window" })
})

test("does not prompt for a retry or resize Desktop after the user restores it while Chromium is placing", async () => {
  const placement = windowPlacement()
  const reply = Promise.withResolvers<"placed">()
  let desktop = full

  const options: Parameters<typeof placement.show>[0] = {
    sessionID: "conversation",
    current: () => desktop,
    place: () => reply.promise,
    async resize(bounds) {
      desktop = { ...desktop, app: bounds, maximized: false }

      return true
    },
  }

  const first = placement.show(options)
  desktop = { ...full, app: restored, maximized: false }
  reply.resolve("placed")
  expect(windowFeedback("focused", await first)).toEqual({ focus: "focused" })
  expect(await placement.show(options)).toBeUndefined()
  expect(desktop.app).toEqual(restored)
})
