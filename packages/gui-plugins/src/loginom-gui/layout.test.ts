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
  { width: 1024, scale: 1 },
  { width: 1280, scale: 1 },
  { width: 1512, scale: 2 },
  { width: 1920, scale: 1 },
  { width: 2560, scale: 1.25 },
  { width: 3200, scale: 1 },
])("Loginom fills the whole $width px work area at scale $scale", ({ width, scale }) => {
  const workArea = { ...first.workArea, width }
  const display = { ...first, bounds: { ...first.bounds, width }, workArea, scaleFactor: scale }
  for (const platform of ["darwin", "linux", "win32"] as const)
    for (const app of [workArea, { ...workArea, x: 91, width: Math.min(1280, width) }])
      for (const maximized of [true, false])
        expect(layout({ ...full, display, app, maximized }, platform)).toEqual({
          kind: "overlay",
          target: display,
          browser: workArea,
        })
})

test("a wide enough monitor right of the chat gets the whole Loginom window", () => {
  for (const platform of ["linux", "win32"] as const)
    expect(layout({ ...full, others: [second] }, platform)).toEqual({
      kind: "beside",
      target: second,
      browser: second.workArea,
    })
  // macOS keeps 1280 points; the 1200 point neighbor is too narrow.
  expect(layout({ ...full, others: [second] }, "darwin")).toEqual({
    kind: "overlay",
    target: first,
    browser: first.workArea,
  })
  const narrow = { ...second, scaleFactor: 1 }
  expect(layout({ ...full, others: [narrow] }, "linux")).toEqual({
    kind: "overlay",
    target: first,
    browser: first.workArea,
  })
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
