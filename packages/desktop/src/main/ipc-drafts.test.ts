import { expect, mock, test } from "bun:test"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { compileFunction } from "node:vm"
import type { MessageBoxOptions } from "electron"
import ts from "typescript"

function setupDraftIpc(focused = true) {
  const app = Object.assign(new EventEmitter(), { getPath: () => "test-profile" })
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  const getAllWindows = mock((): { isDestroyed(): boolean }[] => [win])
  const showMessageBox = mock(async (_parent: unknown, _options: MessageBoxOptions) => {})
  const write = mock((_name: string, _message: string, _data?: unknown, _level?: string) => {})
  const attempts: string[] = []
  const failure = Object.assign(new Error("draft write failed"), { errstr: "database or disk is full" })
  let failing = true
  let callbacks: { onError?: (error: unknown) => void; onSaved?: () => void } | undefined

  // Give this instance its own dependencies so Electron mocks cannot affect other Bun tests.
  const modules = new Map<string, unknown>([
    ["electron", {
      app,
      BrowserWindow: { getFocusedWindow: () => (focused ? win : null), getAllWindows },
      dialog: { showMessageBox },
      ipcMain: { handle() {}, on() {} },
    }],
    ["./draft-store", {
      createDesktopDraftStore(_filename: string, options: typeof callbacks) {
        callbacks = options
        return {
          flush() {
            attempts.push("flush")
            if (failing) throw failure
            options?.onSaved?.()
          },
          close() {
            attempts.push("close")
            if (failing) throw failure
          },
        }
      },
    }],
    ["./desktop-menu-actions", {}],
    ["./logging", { write }],
    ["./store", {}],
    ["./windows", {}],
  ])
  const { outputText } = ts.transpileModule(readFileSync(new URL("./ipc.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
  })
  const requireModule = createRequire(import.meta.url)
  const ipc = {} as typeof import("./ipc")
  compileFunction(outputText, ["require", "exports"])((id: string) => {
    return modules.has(id) ? modules.get(id) : requireModule(id)
  }, ipc)
  ipc.registerIpcHandlers({} as Parameters<typeof ipc.registerIpcHandlers>[0])
  app.emit("browser-window-created", {}, win)

  return {
    app,
    win,
    getAllWindows,
    showMessageBox,
    write,
    attempts,
    failure,
    reportFailure: () => callbacks?.onError?.(failure),
    setFailing(value: boolean) {
      failing = value
    },
  }
}

test("draft IPC reports each write failure episode and retries through shutdown", () => {
  const { app, win, showMessageBox, write, attempts, failure, reportFailure, setFailing } = setupDraftIpc()

  reportFailure()
  expect(showMessageBox).toHaveBeenCalledWith(win, {
    type: "error",
    message: "Could not save the draft. Your changes remain queued for retry. See the logs for details.",
    detail: "drafts.sqlite",
  })
  expect(write).toHaveBeenCalledWith("main", "draft persistence failed", { reason: failure.errstr }, "error")
  expect(() => app.emit("before-quit")).not.toThrow()
  expect(() => win.emit("session-end")).not.toThrow()
  expect(showMessageBox).toHaveBeenCalledTimes(1)

  setFailing(false)
  win.emit("session-end")
  setFailing(true)
  reportFailure()
  expect(() => app.emit("will-quit")).not.toThrow()
  expect(attempts).toEqual(["flush", "flush", "flush", "close"])
  expect(showMessageBox).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenCalledTimes(5)
})

test("draft IPC shows the error on a live fallback window when the last window is destroyed", () => {
  const { win, getAllWindows, showMessageBox, reportFailure } = setupDraftIpc(false)
  getAllWindows.mockReturnValueOnce([win, { isDestroyed: () => true }])

  reportFailure()

  expect(showMessageBox).toHaveBeenCalledWith(win, expect.objectContaining({ type: "error" }))
})

test("draft IPC tries the dialog again after it fails to open", async () => {
  const { showMessageBox, write, reportFailure } = setupDraftIpc()
  showMessageBox.mockRejectedValueOnce(new Error("could not open dialog"))

  reportFailure()
  await Promise.resolve()
  expect(write).toHaveBeenCalledWith("main", "draft error dialog failed", undefined, "warn")
  expect(showMessageBox).toHaveBeenCalledTimes(1)

  reportFailure()

  expect(showMessageBox).toHaveBeenCalledTimes(2)
})
