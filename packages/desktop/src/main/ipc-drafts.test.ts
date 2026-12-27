import { expect, mock, test } from "bun:test"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { compileFunction } from "node:vm"
import type { MessageBoxOptions } from "electron"
import ts from "typescript"
import { createQuitHandler } from "./shutdown"

function setupDraftIpc(focused = true) {
  const app = Object.assign(new EventEmitter(), { getPath: () => "test-profile" })
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  const getAllWindows = mock((): { isDestroyed(): boolean }[] => [win])
  const showMessageBox = mock(async (_parent: unknown, _options: MessageBoxOptions) => {})
  const showMessageBoxSync = mock((_parent: unknown, _options: MessageBoxOptions) => 1)
  const showErrorBox = mock((_title: string, _content: string) => {})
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
      dialog: { showMessageBox, showMessageBoxSync, showErrorBox },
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
    showMessageBoxSync,
    showErrorBox,
    write,
    attempts,
    failure,
    reportFailure: () => callbacks?.onError?.(failure),
    setFailing(value: boolean) {
      failing = value
    },
  }
}

test("draft IPC reports each background write failure episode and retries at session end", () => {
  const { app, win, showMessageBox, write, attempts, failure, reportFailure, setFailing } = setupDraftIpc()

  reportFailure()
  expect(showMessageBox).toHaveBeenCalledWith(win, {
    type: "error",
    message: "Could not save the draft. Your changes remain queued for retry. See the logs for details.",
    detail: "drafts.sqlite",
  })
  expect(write).toHaveBeenCalledWith("main", "draft persistence failed", { reason: failure.errstr }, "error")
  expect(() => win.emit("session-end")).not.toThrow()
  expect(showMessageBox).toHaveBeenCalledTimes(1)

  setFailing(false)
  win.emit("session-end")
  setFailing(true)
  reportFailure()
  expect(attempts).toEqual(["flush", "flush"])
  expect(showMessageBox).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenCalledTimes(3)
})

test("before-quit offers Retry while the window is still open and flushes before shutdown closes it", async () => {
  const { app, win, showMessageBox, showMessageBoxSync, showErrorBox, attempts, reportFailure, setFailing } =
    setupDraftIpc()
  const complete = Promise.withResolvers<void>()
  const closeWindows = mock(async () => {})
  app.prependListener(
    "before-quit",
    createQuitHandler({
      markQuitting() {},
      closeWindows,
      async stop() {},
      quit() {
        app.emit("will-quit")
        complete.resolve()
      },
      onError: complete.reject,
    }),
  )

  reportFailure()
  showMessageBoxSync.mockImplementationOnce(() => {
    expect(closeWindows).not.toHaveBeenCalled()
    expect(attempts).toEqual(["flush"])
    setFailing(false)
    return 0
  })

  app.emit("before-quit", { preventDefault() {} })

  expect(showMessageBoxSync).toHaveBeenCalledWith(win, {
    type: "error",
    message: "Could not save the draft. Your changes remain queued for retry. See the logs for details.",
    detail: "drafts.sqlite",
    buttons: ["Retry", "Quit"],
    defaultId: 0,
    cancelId: 0,
  })
  expect(attempts).toEqual(["flush", "flush"])
  expect(closeWindows).not.toHaveBeenCalled()
  reportFailure()
  expect(showMessageBox).toHaveBeenCalledTimes(2)
  await complete.promise
  expect(attempts).toEqual(["flush", "flush", "close"])
  expect(showErrorBox).not.toHaveBeenCalled()
})

test("choosing Quit skips further dialogs even if the draft still fails to save", () => {
  const { app, attempts, showMessageBox, showMessageBoxSync, showErrorBox, write, failure } = setupDraftIpc()

  app.emit("before-quit")
  app.emit("before-quit")
  app.emit("will-quit")

  expect(attempts).toEqual(["flush", "flush", "close"])
  expect(showMessageBoxSync).toHaveBeenCalledTimes(1)
  expect(showMessageBox).not.toHaveBeenCalled()
  expect(showErrorBox).not.toHaveBeenCalled()
  expect(write).toHaveBeenCalledTimes(3)
  expect(write).toHaveBeenLastCalledWith("main", "draft persistence failed", { reason: failure.errstr }, "error")
})

test("a successful save clears the previous choice to quit", () => {
  const { app, win, showMessageBoxSync, setFailing } = setupDraftIpc()

  app.emit("before-quit")
  setFailing(false)
  win.emit("session-end")
  setFailing(true)
  app.emit("before-quit")

  expect(showMessageBoxSync).toHaveBeenCalledTimes(2)
})

test("will-quit logs a final write failure and reports that the latest changes could not be written", () => {
  const { app, showMessageBox, showMessageBoxSync, showErrorBox, write, failure } = setupDraftIpc()

  expect(() => app.emit("will-quit")).not.toThrow()

  expect(write).toHaveBeenCalledWith("main", "draft persistence failed", { reason: failure.errstr }, "error")
  expect(showErrorBox).toHaveBeenCalledWith(
    "Could not save the draft before closing. The latest changes could not be written. See the logs for details.",
    "drafts.sqlite",
  )
  expect(showMessageBox).not.toHaveBeenCalled()
  expect(showMessageBoxSync).not.toHaveBeenCalled()
})

test("before-quit continues if the Retry/Quit dialog fails to open", () => {
  const { app, attempts, showMessageBoxSync, showErrorBox, write } = setupDraftIpc()
  showMessageBoxSync.mockImplementationOnce(() => {
    throw new Error("could not open dialog")
  })

  expect(() => app.emit("before-quit")).not.toThrow()
  expect(attempts).toEqual(["flush"])
  expect(showMessageBoxSync).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledWith("main", "draft error dialog failed", undefined, "warn")

  app.emit("will-quit")
  expect(showErrorBox).toHaveBeenCalledTimes(1)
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
