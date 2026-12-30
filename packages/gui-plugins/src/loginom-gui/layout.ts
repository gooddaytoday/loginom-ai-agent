import type { Rectangle } from "electron"

type Display = { id: number; bounds: Rectangle; workArea: Rectangle; scaleFactor: number }

export type Snapshot = {
  app: Rectangle
  display: Display
  others: readonly Display[]
  maximized: boolean
  fullscreen: boolean
  minimumWidth: number
}

// The window machine still types its chat-sharing restore path; layout no longer plans a split.
type Placement =
  | { kind: "beside" | "overlay"; target: Display; browser: Rectangle }
  | { kind: "split"; target: Display; app: Rectangle; browser: Rectangle }

// Owner decision loginom-window-fullscreen: Loginom fills a whole screen on every platform, as the 0.4.5 builder did.
// A wide enough monitor right of the chat keeps the conversation visible.
export function layout(snapshot: Snapshot, platform: NodeJS.Platform): Placement {
  const { app, display, others } = snapshot
  const area = display.workArea
  const target = others
    .filter(
      ({ workArea }) =>
        workArea.x >= area.x + area.width && workArea.y < app.y + app.height && workArea.y + workArea.height > app.y,
    )
    .filter((candidate) => candidate.workArea.width >= loginomMinimumWidth(candidate, platform))
    .sort((first, second) => first.workArea.x - second.workArea.x)[0]

  if (target) return { kind: "beside", target, browser: { ...target.workArea } }

  return { kind: "overlay", target: display, browser: { ...area } }
}

function loginomMinimumWidth(display: Display, platform: NodeJS.Platform) {
  // Chromium is launched at device scale 1. Windows and Linux receive physical window bounds.
  // Reserve the usual restoration frame. The runtime can correct for the measured viewport.
  if (platform === "win32") return Math.ceil(1296 / display.scaleFactor)
  if (platform === "linux") return Math.ceil(1288 / display.scaleFactor)
  return 1280
}

export function chromiumBounds(
  bounds: Rectangle,
  target: Pick<Display, "scaleFactor">,
  platform: NodeJS.Platform,
  dipToScreen: (bounds: Rectangle) => Rectangle,
  displays: readonly Pick<Display, "bounds" | "scaleFactor">[],
) {
  if (platform === "win32") return dipToScreen(bounds)

  if (platform !== "linux") return bounds
  const physical = linuxPixelBounds(bounds, target.scaleFactor)
  // Chromium/X11 shrinks both dimensions if the window size matches any monitor.
  const matchesMonitor = displays.some((display) => {
    const monitor = linuxPixelBounds(display.bounds, display.scaleFactor)
    return monitor.width === physical.width && monitor.height === physical.height
  })

  return matchesMonitor ? { ...physical, height: Math.max(1, physical.height - 1) } : physical
}

function linuxPixelBounds(bounds: Rectangle, scale: number) {
  const x = Math.round(bounds.x * scale)
  const y = Math.round(bounds.y * scale)
  return {
    x,
    y,
    width: Math.round((bounds.x + bounds.width) * scale) - x,
    height: Math.round((bounds.y + bounds.height) * scale) - y,
  }
}

export function equal(first: Rectangle, second: Rectangle, tolerance = 0) {
  return (
    Math.abs(first.x - second.x) <= tolerance &&
    Math.abs(first.y - second.y) <= tolerance &&
    Math.abs(first.width - second.width) <= tolerance &&
    Math.abs(first.height - second.height) <= tolerance
  )
}
