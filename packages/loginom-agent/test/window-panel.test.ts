import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import type { WindowPanel } from "@loginom-ai-agent/loginom-host/windows"
import type { Tool } from "@opencode/schema/tool"
import { setPanelLocale, usesWindow, windowPanels } from "../src/window-panel"

const session = "ses_1"
// Local time, as the person's clock shows it.
const start = new Date(2026, 11, 23, 12).getTime()

beforeEach(() => {
  jest.useFakeTimers({ now: start })
  setPanelLocale("ru")
})
afterEach(() => {
  jest.useRealTimers()
})

const settle = async () => {
  for (let index = 0; index < 20; index++) await Promise.resolve()
}

function open(options: { busy?: () => boolean; sentAt?: number; subagent?: boolean } = {}) {
  const sent: WindowPanel[] = []
  const interrupted: string[] = []
  const panels = windowPanels({
    send: async (_, panel) => {
      sent.push(panel)
      return options.busy?.() ?? false
    },
    sentAt: async () => options.sentAt,
    interrupt: async (id) => interrupted.push(id),
    subagent: async () => options.subagent === true,
  })
  const call = (id: string, tool: string, input: Record<string, unknown> = {}) =>
    panels.called(session, { id, tool: `loginom_${tool}`, input })
  const done = (id: string, metadata: Tool.Metadata = {}, text = "") =>
    panels.settled(session, id, { metadata, content: text })
  return { panels, sent, interrupted, call, done, last: () => sent.at(-1) }
}

const node = (type: string, label?: string) => ({ target: { type, ...(label && { label }) } })

test("the panel appears with the first call that needs the window and tells the last three finished steps", async () => {
  const { panels, sent, call, done, last } = open({ sentAt: start - 3 * 60_000 })
  panels.started(session)
  await settle()
  call("a", "file_profile", { path: "/data/sales.csv" })
  done("a")
  call("b", "dock_action_describe")
  done("b")
  expect(sent).toEqual([])

  call("c", "dock_prepare")
  expect(last()).toMatchObject({ state: "work", title: "Агент работает", now: "Открываю Loginom…", time: "идёт 3 мин", button: "Остановить" })
  done("c")
  call("d", "dock_node_apply", node("transform.join_data"))
  done("d")
  call("e", "dock_node_apply", node("transform.filter_data"))
  done("e")
  // Looking around does not push a real step out of the list.
  call("f", "dock_workspace_observe")
  done("f")
  call("g", "dock_node_apply", node("transform.sorting"))
  done("g")
  call("h", "dock_node_apply", node("transform.group_data", "Итоги"))
  expect(last()).toMatchObject({
    now: "Считаю итоги по группам: «Итоги»…",
    done: ["Соединил таблицы", "Отобрал нужные строки", "Упорядочил строки"],
  })
  done("h")
  call("i", "dock_node_group", { label: "Подготовка продаж", nodes: [] })
  expect(last()).toMatchObject({ now: "Собираю шаги в подмодель: «Подготовка продаж»…" })
  done("i")
  call("j", "dock_node_ungroup", { label: "Подготовка продаж", node: {} })
  expect(last()).toMatchObject({
    now: "Выношу шаги из подмодели: «Подготовка продаж»…",
    done: ["Упорядочил строки", "Посчитал итоги по группам: «Итоги»", "Собрал шаги в подмодель: «Подготовка продаж»"],
  })
})

test("a failed or interim answer is not a finished step, and a step said twice in a row is one line", () => {
  const { panels, call, done, last } = open()
  panels.started(session)
  call("a", "dock_node_apply", node("transform.join_data"))
  panels.settled(session, "a", undefined)
  call("b", "dock_node_apply", node("transform.join_data"))
  done("b", { loginomPending: true })
  call("c", "dock_node_apply", node("transform.join_data"))
  done("c", { loginom: { status: "FAILED" } })
  expect(last()?.done).toEqual([])
  for (const id of ["d", "e"]) {
    call(id, "dock_node_apply", node("transform.sorting"))
    done(id)
  }
  expect(last()?.done).toEqual(["Упорядочил строки"])
})

test("a running wait tells the phase Loginom reports, as the chat's live line does", () => {
  const { panels, call, last } = open()
  panels.started(session)
  call("a", "dock_node_wait")
  expect(last()?.now).toBe("Жду расчёт…")
  panels.progress(session, "a", {
    loginomStep: { version: 1, phase: "executing", startedAt: start, lastReplyAt: null, stalledSince: null, substep: null },
  })
  expect(last()?.now).toBe("Выполняю шаг в Loginom…")
})

test("between calls the panel says that the agent thinks or writes", () => {
  const { panels, call, done, last } = open()
  panels.started(session)
  call("a", "dock_prepare")
  done("a")
  expect(last()?.now).toBe("Думаю над задачей…")
  panels.writing(session)
  expect(last()?.now).toBe("Пишу ответ…")
})

test("the panel is repeated while the turn runs and falls silent after it", async () => {
  const { panels, sent, call, last } = open()
  panels.started(session)
  call("a", "dock_prepare")
  const before = sent.length
  jest.advanceTimersByTime(15_000)
  expect(sent.length).toBe(before + 3)
  await panels.ended(session, "succeeded")
  expect(last()?.state).toBe("done")
  const after = sent.length
  jest.advanceTimersByTime(60_000)
  expect(sent.length).toBe(after)
})

test("a finished turn tells a person who comes back when it ended, how long it took and what was done", async () => {
  const { panels, call, done, last } = open({ sentAt: start })
  panels.started(session)
  await settle()
  call("a", "dock_node_apply", node("transform.group_data"))
  done("a")
  call("b", "dock_action_run", { action_key: "package.save_checkpoint" })
  done("b")
  jest.advanceTimersByTime(6 * 60_000 + 20_000)
  await panels.ended(session, "succeeded")
  expect(last()).toEqual({
    state: "done",
    title: "Готово в 12:06",
    time: "работал 6 мин",
    done: ["Посчитал итоги по группам", "Сохранил пакет"],
    button: "Открыть чат",
    close: "Закрыть",
  })
})

test("a question opens the window until the answer, and one that closes at once never shows", async () => {
  const { panels, sent, call, last } = open()
  panels.started(session)
  call("a", "dock_prepare")
  panels.asked(session, "quick")
  jest.advanceTimersByTime(200)
  panels.answered(session, "quick")
  jest.advanceTimersByTime(1_000)
  expect(sent.some((panel) => panel.state === "ask")).toBe(false)

  panels.asked(session, "form")
  jest.advanceTimersByTime(300)
  expect(last()).toEqual({ state: "ask", title: "Агент спрашивает вас в чате", done: [], button: "Открыть чат" })
  panels.answered(session, "form")
  expect(last()?.state).toBe("work")
})

test("a question before the agent used the window shows nothing", () => {
  const { panels, sent } = open()
  panels.started(session)
  panels.asked(session, "form")
  jest.advanceTimersByTime(1_000)
  expect(sent).toEqual([])
})

test("«Остановить» stops once, and the window stays closed until the begun action is complete", async () => {
  let busy = true
  const { panels, interrupted, call, last } = open({ busy: () => busy })
  panels.started(session)
  call("a", "dock_node_apply", node("transform.join_data"))
  await panels.stop(session)
  await panels.stop(session)
  expect(interrupted).toEqual([session])
  expect(last()).toMatchObject({ state: "stopping", title: "Останавливаю…", now: "Заканчиваю начатый шаг" })

  const ended = panels.ended(session, "interrupted")
  await settle()
  expect(last()?.state).toBe("stopping")
  busy = false
  jest.advanceTimersByTime(500)
  await ended
  expect(last()).toMatchObject({ state: "stopped", title: "Остановлено в 12:00", note: "Сделанные шаги на месте", close: "Закрыть" })
})

test("a stop whose action never completes still opens the window after a minute", async () => {
  const { panels, call, last } = open({ busy: () => true })
  panels.started(session)
  call("a", "dock_prepare")
  const ended = panels.ended(session, "interrupted")
  for (let second = 0; second < 61; second++) {
    if (second === 55) expect(last()?.state).toBe("stopping")
    await settle()
    jest.advanceTimersByTime(1_000)
  }
  await ended
  expect(last()?.state).toBe("stopped")
})

test("a model failure says that the agent stopped", async () => {
  const { panels, call, last } = open()
  panels.started(session)
  call("a", "dock_prepare")
  await panels.ended(session, "failed")
  expect(last()).toMatchObject({ state: "fail", title: "Агент остановился в 12:00", note: "Подробности в чате", button: "Открыть чат" })
})

test("a new turn removes the old panel, and a turn without Loginom never shows one", async () => {
  const { panels, sent, call, last } = open()
  panels.started(session)
  call("a", "dock_prepare")
  await panels.ended(session, "succeeded")
  panels.started(session)
  expect(last()?.state).toBe("none")
  const before = sent.length
  call("b", "file_profile", { path: "/data/a.csv" })
  await panels.ended(session, "succeeded")
  expect(sent.length).toBe(before)
})

test("a subagent's window closes its panel quietly: the answer is its parent's", async () => {
  const { panels, call, last } = open({ subagent: true })
  panels.started(session)
  call("a", "dock_prepare")
  await panels.ended(session, "succeeded")
  expect(last()?.state).toBe("none")
})

test("a message sent while the agent stops keeps the window closed over the step it still finishes", async () => {
  const { panels, sent, call, last } = open({ busy: () => true })
  panels.started(session)
  call("a", "dock_node_apply", node("transform.join_data"))
  await panels.stop(session)
  const before = sent.length
  const ended = panels.ended(session, "interrupted")
  panels.started(session)
  await settle()
  jest.advanceTimersByTime(500)
  await ended
  expect(last()?.state).toBe("work")
  expect(sent.slice(before).map((panel) => panel.state)).not.toContain("none")
  await panels.ended(session, "succeeded")
  expect(last()?.state).toBe("done")
})

test("a call that comes before its turn's event, or in the middle of a turn, still has a panel", async () => {
  const { panels, sent, call, last } = open()
  call("a", "dock_prepare")
  expect(last()).toMatchObject({ state: "work", now: "Открываю Loginom…" })
  panels.started(session)
  expect(sent.some((panel) => panel.state === "none")).toBe(false)
  await panels.ended(session, "succeeded")
  panels.started(session)
  expect(last()?.state).toBe("none")
})

test("a conversation moved to another folder is no longer followed here", () => {
  const { panels, sent, call } = open()
  panels.started(session)
  call("a", "dock_prepare")
  panels.moved(session)
  const before = sent.length
  jest.advanceTimersByTime(20_000)
  expect(sent.length).toBe(before)
})

test("a deleted conversation sends nothing more", () => {
  const { panels, sent, call } = open()
  panels.started(session)
  call("a", "dock_prepare")
  panels.deleted(session)
  const before = sent.length
  jest.advanceTimersByTime(20_000)
  expect(sent.length).toBe(before)
})

test("a delivered file has the name the person knows, and the panel follows the chat's language", () => {
  const artifact = "11111111-2222-4333-8444-555555555555"
  const { panels, call, done, last } = open()
  panels.started(session)
  call("a", "file_admit", { path: "/data/Продажи.csv" })
  done("a", {}, `{"artifact_id":"${artifact}"}`)
  call("b", "dock_artifact_deliver", { artifact_id: artifact })
  expect(last()?.now).toBe("Передаю «Продажи.csv» в Loginom…")
  setPanelLocale("en")
  panels.refresh()
  expect(last()).toMatchObject({ title: "The agent is working", time: "less than a minute so far", button: "Stop" })
})

test("only tools that work in the window count", () => {
  expect(["loginom_dock_prepare", "loginom_dock_node_apply", "loginom_browser_click"].every(usesWindow)).toBe(true)
  expect(
    ["loginom_dock_action_describe", "loginom_package_inspect", "loginom_file_profile", "loginom_search", "read"].some(usesWindow),
  ).toBe(false)
})
