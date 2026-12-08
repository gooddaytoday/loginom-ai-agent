import type { Rectangle } from "electron"

type Display = { id: number; bounds: Rectangle; workArea: Rectangle; scaleFactor: number }

// Keep the chat usable even when its Electron window has no native minimum.
const minimumChatWidth = 480

export type Snapshot = {
  app: Rectangle
  display: Display
  others: readonly Display[]
  maximized: boolean
  fullscreen: boolean
  minimumWidth: number
}

export function layout(snapshot: Snapshot, mode: "startup" | "show", platform: NodeJS.Platform) {
  const { app, display, others, maximized, fullscreen, minimumWidth } = snapshot
  const area = display.workArea
  const edge = app.x + app.width

  const right = others
    .filter(
      ({ workArea }) =>
        workArea.x >= area.x + area.width && workArea.y < app.y + app.height && workArea.y + workArea.height > app.y,
    )
    .sort((first, second) => first.workArea.x - second.workArea.x)

  for (const target of [...right, display]) {
    const available = target.workArea.x + target.workArea.width - Math.max(edge, target.workArea.x)
    const minimum = loginomMinimumWidth(target, platform)

    if (mode === "startup" && platform === "darwin" && (target === display || available >= minimum)) {
      return { kind: "work-area", target, browser: target.workArea } as const
    }

    if (available < minimum) continue

    const desired = Math.max(minimum, Math.round(target.workArea.width * 0.45))

    return {
      kind: "beside",
      target,
      browser: { ...target.workArea, x: Math.max(edge, target.workArea.x), width: Math.min(available, desired) },
    } as const
  }

  const minimum = loginomMinimumWidth(display, platform)
  const chatWidth = Math.min(Math.floor(area.width / 2), area.width - minimum)

  if (
    mode === "show" &&
    !others.length &&
    (maximized || fullscreen) &&
    chatWidth >= Math.max(minimumWidth, minimumChatWidth)
  ) {
    return {
      kind: "split",
      target: display,
      app: { ...area, width: chatWidth },
      browser: { ...area, x: area.x + chatWidth, width: area.width - chatWidth },
    } as const
  }

  const width = Math.min(area.width, Math.max(minimum, Math.round(area.width * 0.45)))

  return { kind: "overlay", target: display, browser: { ...area, x: area.x + area.width - width, width } } as const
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
