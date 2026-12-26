import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { Product } from "@loginom-ai-agent/product"
import type { Loginom } from "@opencode-ai/schema/loginom"
import {
  createLoginomSettings,
  createLoginomConnectionStatus,
  loginomBrowserMessage,
  watchLoginomApplication,
} from "../src/components/settings-loginom-state"

function setup(initial: Partial<Loginom.View> = {}) {
  let view: Loginom.View = {
    revision: 1,
    generation: 1,
    url: "http://loginom.test/app/",
    username: "user",
    folder: "/user",
    hasPassword: false,
    state: "ready",
    ...initial,
  }
  const checks: Loginom.Candidate[] = []
  const saves: Array<{ revision: number; validationId: string }> = []
  const closed: Loginom.View[] = []
  const api: Loginom.API = {
    read: async () => ({ ...view }),
    status: async () => ({ ...view }),
    check: async (candidate) => {
      checks.push(candidate)
      return { validationId: "checked", expiresAt: Date.now() + 10000 }
    },
    save: async (input) => {
      saves.push(input)
      view = { ...view, revision: view.revision + 1, generation: view.generation + 1 }
      return { ...view }
    },
    cancelPending: async () => ({ ...view, state: "ready" }),
    acknowledgeRecovery: async () => ({ ...view, state: "ready" }),
  }
  const root = createRoot((dispose) => ({
    dispose,
    form: createLoginomSettings(
      api,
      (current) => closed.push(current),
      async () => {},
    ),
  }))
  return {
    ...root,
    api,
    checks,
    saves,
    closed,
    update: (next: Partial<Loginom.View>) => {
      view = { ...view, ...next }
    },
  }
}

describe("Loginom settings", () => {
  test("connection notice follows actual configuration, including saving and resetting a passwordless connection", async () => {
    const f = setup({ state: "unconfigured", generation: 0 })
    const notice = createRoot((dispose) => ({ dispose, connection: createLoginomConnectionStatus(f.api) }))
    try {
      expect(notice.connection.required()).toBe(false)
      await notice.connection.refresh()
      expect(notice.connection.required()).toBe(true)
      f.update({ state: "ready", generation: 1, hasPassword: false })
      await notice.connection.refresh()
      expect(notice.connection.required()).toBe(false)
      f.update({ state: "unconfigured", generation: 0 })
      await notice.connection.refresh()
      expect(notice.connection.required()).toBe(true)
      f.api.status = async () => {
        throw new Error("offline")
      }
      await notice.connection.refresh()
      expect(notice.connection.required()).toBe(false)
    } finally {
      notice.dispose()
      f.dispose()
    }
  })

  test("connection status ignores a bridge response after the button is disposed", async () => {
    const f = setup()
    const pending = Promise.withResolvers<Loginom.View>()
    f.api.status = () => pending.promise
    const notice = createRoot((dispose) => ({ dispose, connection: createLoginomConnectionStatus(f.api) }))
    const refresh = notice.connection.refresh()
    notice.dispose()
    pending.resolve({ ...(await f.api.read()), state: "unconfigured" })
    await refresh
    expect(notice.connection.required()).toBe(false)
    f.dispose()
  })

  test("a new profile can check and save unchanged connection defaults", async () => {
    const f = setup({
      revision: 0,
      generation: 0,
      url: Product.connection.url,
      username: Product.connection.username,
      state: "unconfigured",
    })
    try {
      await f.form.load()
      expect(f.form.canSave()).toBe(true)
      await f.form.submit(false)
      expect(await f.api.read()).toMatchObject({ revision: 0, generation: 0, state: "unconfigured" })
      expect(f.saves).toHaveLength(0)
      expect(f.closed).toHaveLength(0)
      expect(f.form.canSave()).toBe(true)

      f.update({ state: "ready" })
      await f.form.submit(true)
      const candidate = {
        revision: 0,
        url: Product.connection.url,
        username: Product.connection.username,
        password: { operation: "empty" },
      }
      expect(f.checks).toEqual([candidate, candidate])
      expect(f.saves).toEqual([{ revision: 0, validationId: "checked" }])
      expect(f.closed).toHaveLength(1)
      expect(f.closed[0]).toMatchObject({ revision: 1, generation: 1, state: "ready" })
      expect(f.form.canSave()).toBe(false)
    } finally {
      f.dispose()
    }
  })
  test("a rejected first-run login keeps the wizard open without saving and can be corrected", async () => {
    const f = setup({ state: "unconfigured", revision: 0, generation: 0 })
    f.api.check = async () => ({
      validationId: "checked",
      expiresAt: Date.now() + 10000,
      browser: { state: "failed", failure: "LOGINOM_LOGIN_REJECTED" },
    })
    try {
      await f.form.load()
      f.form.edit({ username: "draft", password: "incorrect", passwordMode: "replace" })
      await f.form.submit(true)
      expect(f.saves).toHaveLength(0)
      expect(f.closed).toHaveLength(0)
      expect(f.form.state.view).toMatchObject({ state: "unconfigured", revision: 0, generation: 0 })
      expect(f.form.state.failed).toBe(true)
      expect(f.form.state.message).toBe("loginom.invalidPassword")
      expect(f.form.state.checkedBrowser).toEqual({ state: "failed", failure: "LOGINOM_LOGIN_REJECTED" })
      expect(f.form.state.username).toBe("draft")
      expect(f.form.state.password).toBe("incorrect")
      expect(f.form.canSave()).toBe(true)
      await f.form.refresh()
      expect(f.form.state.message).toBe("loginom.invalidPassword")

      f.form.edit({ password: "correct" })
      expect(f.form.state.message).toBeUndefined()
      f.api.check = async () => ({
        validationId: "corrected",
        expiresAt: Date.now() + 10000,
        browser: { state: "verified" },
      })
      f.update({ state: "ready", browser: { state: "verified" } })
      await f.form.submit(true)
      expect(f.saves).toEqual([{ revision: 0, validationId: "corrected" }])
      expect(f.closed).toHaveLength(1)
      expect(f.closed[0]).toMatchObject({ state: "ready", revision: 1, generation: 1 })
    } finally {
      f.dispose()
    }
  })
  test("an unavailable first-run server still allows saving with a browser warning", async () => {
    const browser: Loginom.BrowserStatus = { state: "failed", failure: "LOGINOM_LOGIN_UNAVAILABLE" }
    const f = setup({ state: "unconfigured", revision: 0, generation: 0 })
    f.api.check = async () => ({ validationId: "checked", expiresAt: Date.now() + 10000, browser })
    try {
      await f.form.load()
      f.update({ state: "ready", browser })
      await f.form.submit(true)
      expect(f.saves).toEqual([{ revision: 0, validationId: "checked" }])
      expect(f.closed).toHaveLength(1)
      expect(f.closed[0]).toMatchObject({ state: "ready", generation: 1, browser })
      expect(f.form.state.failed).toBe(false)
    } finally {
      f.dispose()
    }
  })
  test("a configured profile still allows saving after a rejected login", async () => {
    const browser: Loginom.BrowserStatus = { state: "failed", failure: "LOGINOM_LOGIN_REJECTED" }
    const f = setup({ browser })
    f.api.check = async () => ({ validationId: "checked", expiresAt: Date.now() + 10000, browser })
    try {
      await f.form.load()
      f.form.edit({ password: "replacement", passwordMode: "replace" })
      await f.form.submit(true)
      expect(f.saves).toEqual([{ revision: 1, validationId: "checked" }])
      expect(f.closed).toHaveLength(1)
      expect(f.closed[0]).toMatchObject({ state: "ready", generation: 2, browser })
      expect(f.form.state.failed).toBe(false)
    } finally {
      f.dispose()
    }
  })
  test("checking unchanged defaults in a new profile reports the connection as not saved", async () => {
    const defaults = {
      revision: 0,
      generation: 0,
      url: Product.connection.url,
      username: Product.connection.username,
    }
    const fresh = setup({ ...defaults, state: "unconfigured" })
    const configured = setup({ ...defaults, revision: 1, generation: 1 })
    try {
      await fresh.form.load()
      await fresh.form.submit(false)
      expect(fresh.form.state.message).toBe("loginom.checked")
      const browser = { state: "unknown" as const }
      fresh.api.check = async () => ({ validationId: "checked", expiresAt: Date.now() + 10000, browser })
      await fresh.form.submit(false)
      expect(fresh.form.state.message).toBe("loginom.helpChecked")

      await configured.form.load()
      await configured.form.submit(false)
      expect(configured.form.state.message).toBe("loginom.checkedSaved")
    } finally {
      fresh.dispose()
      configured.dispose()
    }
  })
  test("browser status messages distinguish unchecked sign-in and keep account warnings compatible with saving", () => {
    expect(loginomBrowserMessage()).toBe("loginom.browserUnknown")
    expect(loginomBrowserMessage({ state: "unknown" })).toBe("loginom.browserUnknown")
    expect(loginomBrowserMessage({ state: "verified" })).toBe("loginom.browserVerified")
    expect(loginomBrowserMessage({ state: "failed", failure: "LOGINOM_ACCOUNT_MISMATCH" })).toBe(
      "loginom.browserAccountMismatch",
    )
    expect(loginomBrowserMessage({ state: "failed", failure: "LOGINOM_LOGIN_REJECTED" })).toBe(
      "loginom.invalidPassword",
    )
    expect(loginomBrowserMessage({ state: "failed", failure: "LOGINOM_LOGIN_UNAVAILABLE" })).toBe(
      "loginom.webUnavailable",
    )
    expect(loginomBrowserMessage({ state: "failed", failure: "LOGINOM_BROWSER_START_FAILED" })).toBe(
      "loginom.browserFailed",
    )
  })
  test("a browser warning keeps Help successful and still permits saving", async () => {
    const f = setup({ browser: { state: "unknown" } })
    const browser: Loginom.BrowserStatus = { state: "failed", failure: "LOGINOM_ACCOUNT_MISMATCH" }
    f.api.check = async () => ({ validationId: "checked", expiresAt: Date.now() + 10000, browser })
    try {
      await f.form.load()
      f.form.edit({ password: "replacement", passwordMode: "replace" })
      await f.form.submit(false)
      expect(f.form.state.message).toBe("loginom.helpChecked")
      expect(f.form.state.checkedBrowser).toEqual(browser)
      expect(f.form.state.failed).toBe(false)
      expect(f.form.canSave()).toBe(true)
      f.update({ browser })
      await f.form.submit(true)
      expect(f.saves).toHaveLength(1)
      expect(f.closed[0].browser).toEqual(browser)
      expect(f.form.state.password).toBe("")
    } finally {
      f.dispose()
    }
  })
  test("checking an unknown or failed browser never claims successful sign-in", async () => {
    for (const browser of [
      { state: "unknown" as const },
      { state: "failed" as const, failure: "LOGINOM_LOGIN_REJECTED" as const },
    ]) {
      const f = setup()
      f.api.check = async () => ({ validationId: "checked", expiresAt: Date.now() + 10000, browser })
      try {
        await f.form.load()
        await f.form.submit(false)
        expect(f.form.state.message).toBe("loginom.helpCheckedSaved")
        expect(f.form.state.checkedBrowser).toEqual(browser)
        f.form.edit({ username: "draft" })
        expect(f.form.state.checkedBrowser).toBeUndefined()
      } finally {
        f.dispose()
      }
    }
  })
  test("deferred activation reports Help ready with the separate current browser warning", async () => {
    const f = setup({ state: "pending", revision: 2, browser: { state: "unknown" } })
    try {
      const saved = await f.api.read()
      f.update({ state: "ready", generation: 2, browser: { state: "failed", failure: "LOGINOM_LOGIN_UNAVAILABLE" } })
      const notices: { result: string; browser?: Loginom.BrowserStatus }[] = []
      await watchLoginomApplication(
        f.api,
        saved,
        (result, current) => {
          notices.push({ result, browser: current?.browser })
        },
        async () => {},
      )
      expect(notices).toEqual([{ result: "ready", browser: { state: "failed", failure: "LOGINOM_LOGIN_UNAVAILABLE" } }])
    } finally {
      f.dispose()
    }
  })
  test("initial form uses the product connection defaults", () => {
    const f = setup()
    try {
      expect(f.form.state.url).toBe(Product.connection.url)
      expect(f.form.state.username).toBe(Product.connection.username)
    } finally {
      f.dispose()
    }
  })
  test("recovery sends cloneable IDs across the Desktop bridge", async () => {
    const ids = ["11111111-1111-4111-8111-111111111111"]
    const f = setup({ state: "recoverable-error", recoveries: [...ids] })
    const acknowledged: Array<{ revision: number; ids: readonly string[] }> = []
    f.api.acknowledgeRecovery = async (input) => {
      acknowledged.push(structuredClone(input))
      f.update({ state: "ready", recoveries: [] })
      return f.api.read()
    }
    try {
      await f.form.load()
      await f.form.recover()
      expect(acknowledged).toEqual([{ revision: 1, ids }])
      expect(f.form.state.failed).toBe(false)
      expect(f.form.state.view?.state).toBe("ready")
      expect(f.form.state.view?.recoveries).toEqual([])
    } finally {
      f.dispose()
    }
  })
  test("saved settings awaiting recovery keep the recovery notice without a server failure", async () => {
    const ids = ["11111111-1111-4111-8111-111111111111"]
    const f = setup({ state: "recoverable-error", recoveries: ids })
    try {
      await f.form.load()
      f.form.edit({ password: "replacement", passwordMode: "replace" })
      await f.form.submit(true)
      expect(f.saves).toHaveLength(1)
      expect(f.closed).toHaveLength(0)
      expect(f.form.state.failed).toBe(false)
      expect(f.form.state.message).toBeUndefined()
      expect(f.form.state.view?.recoveries).toEqual(ids)
      expect(f.form.state.baseline?.revision).toBe(2)
      expect(f.form.state.password).toBe("replacement")
    } finally {
      f.dispose()
    }
  })
  test("opening and reverting edits can close without confirmation or writes", async () => {
    const f = setup()
    try {
      await f.form.load()
      expect(f.form.state.password).toBe("")
      expect(f.form.requestClose()).toBe(true)
      f.form.edit({ username: "changed" })
      expect(f.form.requestClose()).toBe(false)
      expect(f.form.state.confirmClose).toBe(true)
      f.form.continueEditing()
      expect(f.form.state.username).toBe("changed")
      f.form.edit({ username: "user" })
      expect(f.form.dirty()).toBe(false)
      expect(f.form.requestClose()).toBe(true)
      expect(f.saves).toHaveLength(0)
    } finally {
      f.dispose()
    }
  })
  test("check uses all draft values without saving or closing; edits clear its result", async () => {
    const f = setup()
    try {
      await f.form.load()
      f.form.edit({
        url: "http://other.test/",
        username: "other",
        password: "new-test-password",
        passwordMode: "replace",
      })
      await f.form.submit(false)
      expect(f.checks[0]).toEqual({
        revision: 1,
        url: "http://other.test/",
        username: "other",
        password: { operation: "replace", value: "new-test-password" },
      })
      expect(f.form.state.message).toBe("loginom.checked")
      expect(f.form.state.password).toBe("new-test-password")
      expect(f.saves).toHaveLength(0)
      expect(f.closed).toHaveLength(0)
      f.form.edit({ username: "another" })
      expect(f.form.state.message).toBeUndefined()
    } finally {
      f.dispose()
    }
  })
  test("unchanged secrets are preserved, never replaced by the visual mask", async () => {
    const f = setup({ hasPassword: true })
    try {
      await f.form.load()
      await f.form.submit(false)
      expect(f.form.state.message).toBe("loginom.checkedSaved")
      // The built-in knowledge key replaced the user key; the form never sends one.
      expect(f.checks[0]).not.toHaveProperty("apiKey")
      expect(f.checks[0].password).toEqual({ operation: "preserve" })
      expect(f.form.canSave()).toBe(false)
      await f.form.submit(true)
      expect(f.saves).toHaveLength(0)
    } finally {
      f.dispose()
    }
  })
  test.each([{ url: "https://other.example/" }, { username: "User" }])(
    "editing the connection identity requires a password choice (%j)",
    async (edit) => {
      const f = setup({ hasPassword: true })
      try {
        await f.form.load()
        f.form.edit(edit)
        expect(f.form.state.passwordMode).toBe("replace")
        for (const save of [false, true]) {
          await f.form.submit(save)
          expect(f.form.state.message).toBe("loginom.passwordRequired")
        }
        expect(f.checks).toEqual([])
        expect(f.saves).toEqual([])

        f.form.edit({ url: "http://loginom.test/app/", username: "user" })
        expect(f.form.state.passwordMode).toBe("preserve")
        expect(f.form.dirty()).toBe(false)
        f.form.edit({ url: "http://LOGINOM.test/app/?testable=true" })
        await f.form.submit(false)
        expect(f.checks.pop()?.password).toEqual({ operation: "preserve" })

        f.form.edit(edit)
        f.form.edit({ passwordMode: "empty" })
        await f.form.submit(false)
        expect(f.checks.pop()?.password).toEqual({ operation: "empty" })
        f.form.edit({ password: "fixture-new", passwordMode: "replace" })
        await f.form.submit(false)
        expect(f.checks.pop()?.password).toEqual({ operation: "replace", value: "fixture-new" })
      } finally {
        f.dispose()
      }
    },
  )

  test.each([{ url: "https://other.example/" }, { username: "User" }])(
    "editing a configured passwordless connection requires an explicit password choice (%j)",
    async (edit) => {
      const f = setup()
      try {
        await f.form.load()
        f.form.edit({ url: "http://LOGINOM.test/app/?testable=true" })
        expect(f.form.state.passwordMode).toBe("empty")
        f.form.edit(edit)
        expect(f.form.state.passwordMode).toBe("replace")
        await f.form.submit(false)
        expect(f.form.state.message).toBe("loginom.passwordRequired")
        expect(f.checks).toEqual([])

        f.form.edit({ url: "http://loginom.test/app/", username: "user" })
        expect(f.form.state.passwordMode).toBe("empty")
        expect(f.form.dirty()).toBe(false)

        f.form.edit(edit)
        f.form.edit({ passwordMode: "empty" })
        await f.form.submit(false)
        expect(f.checks).toHaveLength(1)
        expect(f.checks[0].password).toEqual({ operation: "empty" })
      } finally {
        f.dispose()
      }
    },
  )

  test("the settings form reports a password requirement from the host", async () => {
    const f = setup({ hasPassword: true })
    f.api.check = async () => {
      throw Error("Error invoking remote method 'loginom-check': Error: LOGINOM_PASSWORD_REQUIRED")
    }
    try {
      await f.form.load()
      await f.form.submit(false)
      expect(f.form.state.message).toBe("loginom.passwordRequired")
    } finally {
      f.dispose()
    }
  })

  test("a first save awaiting activation keeps the draft for retry if activation fails", async () => {
    const f = setup({ state: "unconfigured", revision: 0, generation: 0 })
    try {
      await f.form.load()
      f.form.edit({ username: "draft", password: "replacement", passwordMode: "replace" })
      f.api.save = async () => {
        f.update({ state: "pending", revision: 1 })
        return f.api.read()
      }
      await f.form.submit(true)
      expect(f.closed).toHaveLength(0)
      f.update({ state: "recoverable-error", failure: "LOGINOM_RUNTIME_START_FAILED" })
      await f.form.refresh()
      expect(f.form.state.username).toBe("draft")
      expect(f.form.state.password).toBe("replacement")
      expect(f.form.canSave()).toBe(true)
    } finally {
      f.dispose()
    }
  })
  test("save validates automatically, clears the draft and allows close", async () => {
    const f = setup()
    try {
      await f.form.load()
      f.form.edit({ password: "replacement", passwordMode: "replace" })
      await f.form.submit(true)
      expect(f.checks).toHaveLength(1)
      expect(f.saves).toEqual([{ revision: 1, validationId: "checked" }])
      expect(f.closed).toHaveLength(1)
      expect(f.form.state.password).toBe("")
      expect(f.form.dirty()).toBe(false)
      expect(f.form.requestClose()).toBe(true)
    } finally {
      f.dispose()
    }
  })
  test("a rejected built-in key keeps the form and draft; no persistence takes place", async () => {
    const f = setup()
    try {
      await f.form.load()
      f.api.check = async () => {
        throw Error("LOGINOM_KNOWLEDGE_AUTH_FAILED")
      }
      f.form.edit({ username: "draft", passwordMode: "empty" })
      await f.form.submit(true)
      expect(f.form.state.message).toBe("loginom.invalidKey")
      expect(f.form.state.username).toBe("draft")
      expect(f.saves).toHaveLength(0)
      expect(f.closed).toHaveLength(0)
    } finally {
      f.dispose()
    }
  })
  test("storage failure does not close the form or clear the entered password", async () => {
    const f = setup()
    try {
      await f.form.load()
      f.api.save = async () => {
        throw Error("LOGINOM_STORE_WRITE_FAILED")
      }
      f.form.edit({ password: "replacement", passwordMode: "replace" })
      await f.form.submit(true)
      expect(f.closed).toHaveLength(0)
      expect(f.form.state.failed).toBe(true)
      expect(f.form.state.password).toBe("replacement")
    } finally {
      f.dispose()
    }
  })
  test("cannot close or submit again during a check", async () => {
    const f = setup()
    try {
      await f.form.load()
      const checking = Promise.withResolvers<{ validationId: string; expiresAt: number }>()
      let calls = 0
      f.api.check = () => {
        calls++
        return checking.promise
      }
      f.form.edit({ password: "replacement", passwordMode: "replace" })
      const save = f.form.submit(true)
      expect(f.form.requestClose()).toBe(false)
      await f.form.submit(true)
      expect(calls).toBe(1)
      checking.resolve({ validationId: "checked", expiresAt: Date.now() + 10000 })
      await save
      expect(f.closed).toHaveLength(1)
    } finally {
      f.dispose()
    }
  })
  test("waits for immediate activation and reports failure without closing", async () => {
    const f = setup()
    try {
      await f.form.load()
      const current = await f.api.read()
      f.api.save = async () => ({ ...current, state: "starting", revision: 2 })
      f.api.status = async () => ({ ...current, revision: 2, failure: "LOGINOM_RUNTIME_START_FAILED" })
      f.form.edit({ password: "replacement", passwordMode: "replace" })
      await f.form.submit(true)
      expect(f.closed).toHaveLength(0)
      expect(f.form.state.failed).toBe(true)
      expect(f.form.state.baseline?.revision).toBe(2)
      expect(f.form.state.password).toBe("replacement")
    } finally {
      f.dispose()
    }
  })
  test("pending save closes with a distinct pending result", async () => {
    const f = setup()
    try {
      await f.form.load()
      const current = await f.api.read()
      f.api.save = async () => ({ ...current, state: "pending", revision: 2 })
      f.form.edit({ password: "replacement", passwordMode: "replace" })
      await f.form.submit(true)
      expect(f.closed[0].state).toBe("pending")
      expect(f.form.requestClose()).toBe(true)
    } finally {
      f.dispose()
    }
  })
  test("status refresh preserves a dirty draft and its original revision", async () => {
    const f = setup()
    try {
      await f.form.load()
      f.form.edit({ password: "replacement", passwordMode: "replace", username: "draft" })
      f.update({ revision: 2, generation: 2, username: "external", failure: "LOGINOM_RUNTIME_START_FAILED" })
      await f.form.refresh()
      expect(f.form.state.username).toBe("draft")
      expect(f.form.state.password).toBe("replacement")
      expect(f.form.state.baseline?.revision).toBe(1)
      expect(f.form.state.view?.revision).toBe(2)
      f.form.discard()
      expect(f.form.requestClose()).toBe(true)
    } finally {
      f.dispose()
    }
  })
  test("deferred failure is observable after the settings controller is disposed", async () => {
    const f = setup({ state: "pending", revision: 2 })
    const saved = await f.api.read()
    f.dispose()
    f.update({ state: "ready", failure: "LOGINOM_RUNTIME_START_FAILED" })
    const results: string[] = []
    await watchLoginomApplication(
      f.api,
      saved,
      (result) => results.push(result),
      async () => {},
    )
    expect(results).toEqual(["failed"])
  })
  test("deferred success requires the new generation; cancellation retires the notification", async () => {
    const f = setup({ state: "pending", revision: 2 })
    try {
      const saved = await f.api.read()
      const results: string[] = []
      f.update({ state: "ready", generation: 2 })
      await watchLoginomApplication(
        f.api,
        saved,
        (result) => results.push(result),
        async () => {},
      )
      f.update({ revision: 3 })
      await watchLoginomApplication(
        f.api,
        saved,
        (result) => results.push(result),
        async () => {},
      )
      expect(results).toEqual(["ready", "superseded"])
    } finally {
      f.dispose()
    }
  })
})
