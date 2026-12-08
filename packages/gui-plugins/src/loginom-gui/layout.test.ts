import { expect, test } from "bun:test"
import { chromiumBounds, layout, type Snapshot } from "./layout"

const first = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1601, height: 900 },
  workArea: { x: 0, y: 40, width: 1601, height: 860 },
  scaleFactor: 1,
}

const second = {
  id: 2,
  bounds: { x: 1601, y: -120, width: 1200, height: 920 },
  workArea: { x: 1601, y: -120, width: 1200, height: 920 },
  scaleFactor: 1.25,
}

const full: Snapshot = {
  app: first.workArea,
  display: first,
  others: [],
  maximized: true,
  fullscreen: false,
  minimumWidth: 0,
}

test.each([
  { width: 1024, scale: 1, startup: ["overlay", 0, 1024], show: ["overlay", 0, 1024] },
  { width: 1280, scale: 1, startup: ["overlay", 0, 1280], show: ["overlay", 0, 1280] },
  { width: 1366, scale: 1, startup: ["overlay", 78, 1288], show: ["overlay", 78, 1288] },
  { width: 1440, scale: 1, startup: ["overlay", 152, 1288], show: ["overlay", 152, 1288] },
  { width: 1767, scale: 1, startup: ["overlay", 479, 1288], show: ["overlay", 479, 1288] },
  { width: 1768, scale: 1, startup: ["overlay", 480, 1288], show: ["split", 480, 1288] },
  { width: 1920, scale: 1, startup: ["overlay", 632, 1288], show: ["split", 632, 1288] },
  { width: 2560, scale: 1, startup: ["overlay", 1272, 1288], show: ["split", 1272, 1288] },
  { width: 3200, scale: 1, startup: ["beside", 1760, 1440], show: ["split", 1600, 1600] },
  { width: 1024, scale: 1.25, startup: ["overlay", 0, 1024], show: ["overlay", 0, 1024] },
  { width: 1280, scale: 1.25, startup: ["overlay", 249, 1031], show: ["overlay", 249, 1031] },
  { width: 1366, scale: 1.25, startup: ["overlay", 335, 1031], show: ["overlay", 335, 1031] },
  { width: 1440, scale: 1.25, startup: ["overlay", 409, 1031], show: ["overlay", 409, 1031] },
  { width: 1920, scale: 1.25, startup: ["overlay", 889, 1031], show: ["split", 889, 1031] },
  { width: 2560, scale: 1.25, startup: ["beside", 1408, 1152], show: ["split", 1280, 1280] },
  { width: 3200, scale: 1.25, startup: ["beside", 1760, 1440], show: ["split", 1600, 1600] },
])("places Loginom in a $width px work area at scale $scale", ({ width, scale, startup, show }) => {
  const workArea = { ...first.workArea, width }
  const display = { ...first, bounds: { ...first.bounds, width }, workArea, scaleFactor: scale }
  const app = { ...workArea, width: Math.round(width * 0.55) }

  const started = layout({ ...full, display, app, maximized: false }, "startup", "linux")
  expect([started.kind, started.browser.x, started.browser.width] as const).toEqual(startup)
  expect(started.browser.height).toBe(workArea.height)

  const shown = layout({ ...full, display, app: workArea }, "show", "linux")
  expect([shown.kind, shown.browser.x, shown.browser.width] as const).toEqual(show)
  expect(shown.browser.height).toBe(workArea.height)
})

test.each([
  { width: 1280, kind: "overlay", left: 0, outerWidth: 1280 },
  { width: 1600, kind: "overlay", left: 304, outerWidth: 1296 },
  { width: 2560, kind: "beside", left: 1150, outerWidth: 1296 },
])("Windows reserves space for the frame on a $width px screen", ({ width, kind, left, outerWidth }) => {
  const workArea = { ...first.workArea, width }
  const display = { ...first, bounds: { ...first.bounds, width }, workArea }
  const app = { ...workArea, width: 1150 }

  for (const mode of ["startup", "show"] as const) {
    const plan = layout({ ...full, display, app, maximized: false }, mode, "win32")
    expect(plan.kind).toBe(kind)
    expect(plan.browser).toEqual({ ...workArea, x: left, width: outerWidth })
  }
})

test("explicit Show leaves room for 1280 CSS px without shrinking the chat below its minimum", () => {
  const workArea = { ...first.workArea, width: 1920 }
  const display = { ...first, bounds: { ...first.bounds, width: 1920 }, workArea }
  const snapshot = { ...full, app: workArea, display }

  expect(layout(snapshot, "show", "linux")).toEqual({
    kind: "split",
    target: display,
    app: { ...workArea, width: 632 },
    browser: { ...workArea, x: 632, width: 1288 },
  })
  expect(layout({ ...snapshot, minimumWidth: 900 }, "show", "linux")).toEqual({
    kind: "overlay",
    target: display,
    browser: { ...workArea, x: 632, width: 1288 },
  })
})

test.each([false, true])("macOS fills the work area on startup (second display: %s)", (extended) => {
  const external = {
    ...second,
    bounds: { ...second.bounds, width: 1440 },
    workArea: { ...second.workArea, width: 1440 },
  }

  const display = extended ? external : first
  const snapshot = { ...full, others: extended ? [external] : [] }

  const started = layout(snapshot, "startup", "darwin")

  expect(started.target).toBe(display)
  expect(started.browser).toEqual(display.workArea)
  expect(layout(snapshot, "show", "darwin").browser.width).toBe(1280)
})

test("both modes use the target monitor scale and skip an undersized neighboring monitor", () => {
  for (const mode of ["startup", "show"] as const) {
    expect(layout({ ...full, others: [second] }, mode, "win32")).toEqual({
      kind: "beside",
      target: second,
      browser: { ...second.workArea, width: 1037 },
    })
    const narrow = { ...second, scaleFactor: 1 }
    expect(layout({ ...full, others: [narrow] }, mode, "linux")).toEqual({
      kind: "overlay",
      target: first,
      browser: { ...first.workArea, x: 313, width: 1288 },
    })
    expect(layout({ ...full, others: [second] }, mode, "darwin").target).toBe(first)
    expect(layout({ ...full, app: { ...full.app, width: 313 }, maximized: false }, mode, "linux")).toEqual({
      kind: "beside",
      target: first,
      browser: { ...first.workArea, x: 313, width: 1288 },
    })
  }
})

test("Linux converts to physical bounds at 2x and 1.25x without a rounding gap", () => {
  const bounds = { x: 1601, y: -119, width: 541, height: 920 }

  const notWindows = () => {
    throw Error("Windows converter must not run on Linux")
  }

  const double = { ...second, scaleFactor: 2 }
  expect(chromiumBounds(bounds, double, "linux", notWindows, [double])).toEqual({
    x: 3202,
    y: -238,
    width: 1082,
    height: 1840,
  })
  expect(chromiumBounds(bounds, second, "linux", notWindows, [second])).toEqual({
    x: 2001,
    y: -149,
    width: 677,
    height: 1150,
  })
})

test("Linux preserves the full monitor width without triggering Chromium's full-size window adjustment", () => {
  const bounds = { x: 0, y: 0, width: 1280, height: 900 }
  const target = { bounds, scaleFactor: 1 }

  const notWindows = () => {
    throw Error("Windows converter must not run on Linux")
  }

  expect(chromiumBounds(bounds, target, "linux", notWindows, [target])).toEqual({ ...bounds, height: 899 })
  const workArea = { ...bounds, height: 860 }
  expect(chromiumBounds(workArea, target, "linux", notWindows, [target])).toEqual(workArea)
})

test.each([
  { width: 1280, height: 900, scaleFactor: 1, expectedHeight: 899 },
  { width: 1024, height: 720, scaleFactor: 1.25, expectedHeight: 899 },
  { width: 1280, height: 900, scaleFactor: 1.25, expectedHeight: 900 },
])("Linux compares a neighboring $width x $height DIP monitor at scale $scaleFactor", ({
  width,
  height,
  scaleFactor,
  expectedHeight,
}) => {
  const bounds = { x: 1920, y: 0, width: 1280, height: 900 }
  const target = { bounds: { x: 1280, y: 0, width: 1920, height: 900 }, scaleFactor: 1 }
  const other = { bounds: { x: 0, y: 0, width, height }, scaleFactor }

  const notWindows = () => {
    throw Error("Windows converter must not run on Linux")
  }

  expect(chromiumBounds(bounds, target, "linux", notWindows, [target, other])).toEqual({
    ...bounds,
    height: expectedHeight,
  })
})

test("Windows uses Electron's target-monitor conversion, not a global multiplier", () => {
  const bounds = { x: 1601, y: -120, width: 540, height: 920 }
  const physical = { x: 3202, y: -150, width: 675, height: 1150 }
  expect(
    chromiumBounds(
      bounds,
      second,
      "win32",
      (input) => {
        expect(input).toEqual(bounds)

        return physical
      },
      [],
    ),
  ).toEqual(physical)
})
