import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { compileFunction } from "node:vm"
import type { MessageBoxOptions } from "electron"
import ts from "typescript"

test("draft IPC reports each write failure episode and retries through shutdown", () => {
  const app = Object.assign(new EventEmitter(), { getPath: () => "test-profile" })
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  const dialogTypes: MessageBoxOptions["type"][] = []
  const loggedErrors: string[] = []
  const attempts: string[] = []
  const failure = Object.assign(new Error("draft write failed"), { errstr: "database or disk is full" })
  let failing = true
  let callbacks: { onError?: (error: unknown) => void; onSaved?: () => void } | undefined

  // Give this instance its own dependencies so Electron mocks cannot affect other Bun tests.
  const modules = new Map<string, unknown>([
    ["electron", {
      app,
      BrowserWindow: { getFocusedWindow: () => win },
      dialog: {
        async showMessageBox(parent: unknown, options: MessageBoxOptions) {
          expect(parent).toBe(win)
          dialogTypes.push(options.type)
        },
      },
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
    ["./logging", { write: (_name: string, message: string) => loggedErrors.push(message) }],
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

  callbacks?.onError?.(failure)
  expect(dialogTypes).toEqual(["error"])
  expect(() => app.emit("before-quit")).not.toThrow()
  expect(() => win.emit("session-end")).not.toThrow()
  expect(dialogTypes).toEqual(["error"])

  failing = false
  win.emit("session-end")
  failing = true
  callbacks?.onError?.(failure)
  expect(() => app.emit("will-quit")).not.toThrow()
  expect(attempts).toEqual(["flush", "flush", "flush", "close"])
  expect(dialogTypes).toEqual(["error", "error"])
  expect(loggedErrors).toHaveLength(5)
})
