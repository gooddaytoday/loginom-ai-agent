import { lookupResponse, snapshotResponse } from "./response"
import { connect, views } from "./loginom/adapter"
import { mountDashboard, sandboxFrame } from "./frame"
import { probe } from "./probe"
import type { Update, View } from "./loginom/types"

const doc = document
const message = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? error)
const nodeError = (error: unknown) => Error("Узел завершился с ошибкой: " + message(error) + ". Исправьте сценарий и нажмите ещё раз")
const calculating = "Идёт расчёт"
const dashboardLabel = "Dashboard"
const pageSize = 100
const dataLabel = "Данные узла"
const desktopChannels = [["prod", "Открыть чат в Desktop"], ["beta", "Desktop Beta"], ["dev", "Desktop Dev"]] as const
type DesktopChannel = (typeof desktopChannels)[number][0]
declare const DESKTOP_SCHEMES: Readonly<Record<DesktopChannel, string>>

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = doc.createElement(tag)
  if (text !== undefined) node.textContent = text
  return node
}

function status(padded = true) {
  const note = element("p")
  note.role = "status"
  if (padded) note.style.padding = "0 20px"
  return note
}

function actionButton(text: string) {
  const button = element("button", text)
  button.type = "button"
  button.style.cssText = "cursor:pointer;padding:7px 6px"
  return button
}

start()
function start() {
  const studioHttpsPort = doc.currentScript?.getAttribute("data-dashboard-studio-https-port")
  let supported: boolean | undefined
  const windows = /\bWindows\b/.test(navigator.userAgent)
  async function post(path: string, body: unknown, signal?: AbortSignal) {
    const res = await fetch(location.origin + "/dashboard/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok) throw Error(await res.text())
    return res.json() as Promise<unknown>
  }
  function install(view: View) {
    const api = connect()
    if (!api?.available(view)) return
    const studio = api
    const form = view.Controller
    const toolbar = form.Items.tlbModel
    if (toolbar.getComponent("dashboardApp")) return
    let overlay: HTMLElement | undefined
    let pending: Promise<void> = Promise.resolve(),
      busy = 0
    const finish = () => {
      busy--
    }
    const errors = new Map<string, string>()
    const tab = studio.tab
    let stopFrame: (() => void) | undefined
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      const target = event.target as Node | null
      if (target !== doc.body && !overlay?.contains(target)) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    const remove = () => {
      clearTimeout(refreshTimer)
      doc.removeEventListener("keydown", escape, true)
      stopFrame?.()
      stopFrame = undefined
      overlay?.remove()
      overlay = undefined
    }
    const close = () => {
      remove()
      update()
    }

    async function open() {
      const visual = studio.selected(form)
      if (!visual || overlay) return
      const owner = tab()
      const section = element("section")
      overlay = section
      doc.addEventListener("keydown", escape, true)
      section.id = "dashboard-tab-overlay"
      section.ariaLabel = dashboardLabel
      section.style.cssText =
        "position:absolute;inset:0;z-index:100;display:flex;flex-flow:column;background:#fff;font:14px system-ui;color:#242638"
      const header = element("header")
      header.style.cssText =
        "display:flex;flex-wrap:wrap;gap:4px;align-items:center;justify-content:space-between;padding:2px 16px;background:#393744;color:white"
      const title = element("strong", dashboardLabel)
      const back = actionButton("Вернуться к сценарию")
      back.onclick = close
      header.append(title, back)
      const note = status()
      const feedback = status()
      feedback.style.userSelect = "text"
      section.append(header, note)
      owner.View.el.dom.append(section)
      back.focus()
      const inform = (...contents: (string | HTMLElement)[]) => {
        feedback.replaceChildren(...contents)
        section.append(feedback)
      }
      try {
        const selected = studio.tableNode(visual)
        if (!selected) {
          note.textContent = dashboardLabel + " для этого узла недоступен"
          return
        }
        const node = selected
        note.textContent = busy ? calculating : "Открываем dashboard…"
        const target = await studio.binding(owner, form, node)
        const find = (signal?: AbortSignal) => post("lookup", target, signal).then(lookupResponse)
        let lookup = await find()
        const initialHash = lookup.hash
        const failure = status()
        failure.style.cssText += ";max-height:6em;overflow:auto"
        section.append(failure)
        function reportFailure() {
          const latest = lookup.latest
          const text = latest?.status === "failed"
            ? `Новая публикация ${latest.name} не собрана. ${lookup.hash ? "Открыта предыдущая версия. " : ""}${latest.error ?? ""}`
            : ""
          if (failure.textContent !== text) failure.textContent = text
          failure.hidden = !text
        }
        reportFailure()
        async function checkHost() {
          if (lookup.mode !== "strict" || !lookup.hash) return
          const result = supported ?? (await probe(lookup.appOrigin, doc.body))
          if (result !== null) supported = result
          if (!result) throw Error(result === null
            ? "Хост dashboard недоступен"
            : dashboardLabel + " открывается в Chrome, Edge или Яндекс Браузере на Chromium 152 и новее")
        }
        function prepare(after?: () => Promise<void>) {
          const task = pending.then(async () => {
            if (overlay !== section) return
            if (!(await studio.active(node)) || errors.has(lookup.key)) {
              if (!after) note.textContent = calculating
              try {
                await studio.execute(node)
                errors.delete(lookup.key)
              } catch (e: unknown) {
                errors.set(lookup.key, message(e))
                throw nodeError(e)
              }
            }
            if (overlay === section) await after?.()
          })
          busy++
          pending = task.then(finish, finish)
          return task
        }
        await checkHost()
        await prepare()
        if (overlay !== section) return
        const parameters = () => studio.parameters(form)
        const available = await parameters()
        const values = (params: typeof available) => params.map(({ name, value }) => ({ name, value }))
        const nodeName = await studio.name(node)
        const capture = async (params = available) => {
          if (errors.has(lookup.key)) throw nodeError(errors.get(lookup.key))
          const sample = await studio.table(node, 100, false)
          const rows: typeof sample.rows = []
          const encoder = new TextEncoder()
          let bytes = encoder.encode(JSON.stringify({ schema: sample.schema, rows })).length
          if (bytes > 524_288) throw Error("Схема данных превышает допустимый размер образца")
          // Count each original row once; removing rows by re-encoding the whole sample blocks Studio.
          for (const row of sample.rows) {
            const length = encoder.encode(JSON.stringify(row)).length + (rows.length ? 1 : 0)
            if (bytes + length > 524_288) break
            rows.push(row)
            bytes += length
          }
          const capturedName = await studio.name(node)
          if (overlay !== section) return
          return snapshotResponse(await post("snapshots", {
            binding: target,
            nodeName: capturedName,
            sample: { schema: sample.schema, rows },
            parameters: values(params),
            published: Boolean(lookup.hash),
          }))
        }
        title.textContent = nodeName
        const chatUrl = (id: string, action: "create" | "edit", channel: DesktopChannel = "prod") =>
          `${DESKTOP_SCHEMES[channel]}://dashboard?id=${id}&action=${action}`
        const desktopLinks = (id: string, action: "create" | "edit") =>
          desktopChannels.slice(0, windows ? 3 : 1).map(([channel, label]) => {
            const link = element("a", label)
            link.href = chatUrl(id, action, channel)
            link.target = "_blank"
            link.rel = "noopener"
            link.style.cssText = "display:inline-block;white-space:nowrap;margin-inline-end:.75em"
            return link
          })
        const snapshotAction = (action: (id: string) => void | Promise<void>) => {
          const task = pending.then(async () => {
            if (overlay !== section) return
            const fresh = await capture(await parameters())
            if (overlay !== section || !fresh) return
            await action(fresh.id)
          })
          pending = task.catch((e: unknown) => {
            if (overlay === section) inform(message(e))
          })
        }
        if (lookup.cliButton) {
          const cli = actionButton("Скопировать команду для CLI")
          cli.onclick = () => snapshotAction(async id => {
            const command = `loginom-ai-agent-cli run --dashboard ${id} "<опишите задачу>"`
            let text = command
            try {
              await navigator.clipboard.writeText(command)
              text = "Команда скопирована"
            } catch {
              // Plain HTTP and clipboard policy can require manual copying.
            }
            if (overlay === section) inform(text)
          })
          back.before(cli)
        }
        let refresh: (() => void) | undefined
        if (!lookup.hash) {
          const snapshot = await capture()
          if (!snapshot || overlay !== section) return
          const links = desktopLinks(snapshot.id, "create")
          note.replaceChildren("Опишите dashboard для узла «" + nodeName + "» в чате. ", ...links)
          // On Windows a person can select the installed channel before opening the chat.
          // Elsewhere a long calculation can exhaust the gesture, so leave a clickable link.
          if (!windows) links[0].click()
        } else await show(available)
        schedule()
        function schedule() {
          if (overlay === section) refreshTimer = setTimeout(poll, 3_000)
        }
        async function poll() {
          try {
            const next = await find(AbortSignal.timeout(5_000)).catch(() => null)
            if (overlay !== section || !next || next.key !== lookup.key ||
              next.mode !== lookup.mode || next.appOrigin !== lookup.appOrigin) return
            lookup = next
            reportFailure()
            if (refresh) return refresh()
            if (!lookup.hash || errors.has(lookup.key)) return
            await checkHost()
            await prepare(async () => show(await parameters()))
          } catch (e) {
            if (overlay === section && note.firstChild) note.firstChild.textContent = message(e) + " "
          } finally {
            schedule()
          }
        }
        async function show(available: Awaited<ReturnType<typeof parameters>>) {
          const chat = actionButton("Изменить в чате")
          chat.style.textDecoration = "underline"
          chat.onclick = () => snapshotAction(id => {
            // A queued calculation can outlive the user gesture required for opening Desktop.
            if (windows || !navigator.userActivation?.isActive) {
              inform("Продолжите в Desktop: ", ...desktopLinks(id, "edit"))
              return
            }
            window.open(chatUrl(id, "edit"), "_blank", "noopener")
          })
          const state = async (params = available) => {
            const error = errors.get(lookup.key) ?? null
            return {
              type: "state" as const,
              parameters: values(params),
              table: error === null && (await studio.active(node)) ? await studio.table(node) : null,
              error,
              busy: false,
            }
          }
          let current = await state()
          if (overlay !== section) return
          back.before(chat)
          let dashboard: ReturnType<typeof mountDashboard> | undefined
          let loading: typeof dashboard
          let silentUrl: string | undefined
          function discard() {
            loading?.stop()
            loading?.frame.remove()
            loading = undefined
          }
          stopFrame = () => {
            discard()
            dashboard?.stop()
          }
          const run = (update: Update) => {
            busy++
            offset = 0
            renderData()
            const task = pending.then(async () => {
              current = { ...current, busy: true }
              dashboard?.send(current)
              try {
                await studio.parameters(form, update)
                await studio.execute(node)
                errors.delete(lookup.key)
              } catch (e: unknown) {
                errors.set(lookup.key, message(e))
              }
              current = await parameters().then(state).catch((e: unknown) => ({
                type: "state" as const, parameters: [], table: null, error: message(e), busy: false,
              }))
              dashboard?.send(current)
            })
            const refresh = () => {
              finish()
              if (overlay === section) renderData()
            }
            pending = task.then(refresh, refresh)
          }
          const version = element("span")
          title.after(version)
          available.forEach(parameter => {
            const label = element("label", parameter.name + " ")
            const input = element("input")
            input.type = "number"
            input.step = "any"
            input.value = parameter.value === null ? "" : String(parameter.value)
            input.style.cssText = "width:8em;padding:4px"
            input.onchange = () => {
              const value = input.valueAsNumber
              const valid = Number.isFinite(value) && (!parameter.integer || Number.isSafeInteger(value))
              input.setCustomValidity(valid ? "" : "Недопустимое значение параметра")
              if (!valid) return input.reportValidity()
              run({ name: parameter.name, value })
            }
            label.append(input)
            chat.before(label)
          })
          const data = element("div")
          data.hidden = true
          data.style.cssText = "overflow:auto;padding:0 20px"
          const truncation = status()
          const dataStatus = status(false)
          const previous = element("button", "Назад")
          const next = element("button", "Далее")
          const table = element("table")
          table.ariaLabel = dataLabel
          data.append(dataStatus, previous, next, table)
          let offset = 0
          const toggle = actionButton(dataLabel)
          const renderData = () => {
            const result = busy && !data.hidden ? null : current.table
            truncation.textContent = result?.truncated
              ? result.rows.length === result.totalRows
                ? "Некоторые значения укорочены"
                : `Строк получено ${result.rows.length} из ${result.totalRows}`
              : ""
            truncation.hidden = !truncation.textContent
            if (data.hidden) return
            dataStatus.textContent = busy
              ? calculating
              : current.error ?? (result ? (result.totalRows ? "" : "Нет строк") : "Нет данных узла")
            dataStatus.hidden = !dataStatus.textContent
            table.hidden = !result
            previous.hidden = next.hidden = !result || result.rows.length <= pageSize
            table.replaceChildren()
            if (!result) return
            previous.disabled = offset === 0
            next.disabled = offset + pageSize >= result.rows.length
            const headings = table.createTHead().insertRow()
            for (const column of result.schema) {
              const heading = element("th", column.name)
              heading.scope = "col"
              headings.append(heading)
            }
            const body = table.createTBody()
            for (const values of result.rows.slice(offset, offset + pageSize)) {
              const row = body.insertRow()
              for (const value of values) {
                const cell = row.insertCell()
                if (value === null || value === "") {
                  cell.append(element("em", value === null ? "Нет значения" : "Пустая строка"))
                } else cell.textContent = String(value)
              }
            }
          }
          previous.onclick = () => {
            offset -= pageSize
            renderData()
            if (previous.disabled) next.focus()
          }
          next.onclick = () => {
            offset += pageSize
            renderData()
            if (next.disabled) previous.focus()
          }
          toggle.onclick = () => {
            data.hidden = !data.hidden
            const visible = dashboard ?? loading
            if (visible) visible.frame.hidden = !data.hidden
            toggle.textContent = data.hidden ? dataLabel : "К dashboard"
            renderData()
          }
          chat.before(toggle)
          section.append(truncation, data)
          const stamp = () => {
            version.textContent = lookup.currentVersion ? "Версия " + lookup.currentVersion.name.slice(0, -5) : ""
          }
          refresh = () => {
            const src = lookup.hash && lookup.appOrigin + "/apps/" + lookup.key + "/" + lookup.hash + "/"
            if (loading && loading.frame.src !== src) discard()
            if (src !== silentUrl) silentUrl = undefined
            if (!src) return
            if (dashboard?.frame.src === src) return stamp()
            if (loading || silentUrl === src) return
            const frame = sandboxFrame(src)
            frame.title = dashboardLabel
            frame.style.cssText = "border:0;flex:1;width:100%;min-height:0"
            frame.hidden = !!dashboard || !data.hidden
            const candidate = mountDashboard(frame, {
              close: () => dashboard && dashboard !== candidate ? discard() : close(),
              ready: () => {
                const focused = doc.activeElement
                if (dashboard?.frame === focused || note.contains(focused)) back.focus()
                dashboard?.stop()
                dashboard?.frame.remove()
                loading = undefined
                dashboard = candidate
                frame.hidden = !data.hidden
                candidate.send(current)
                note.remove()
                stamp()
              },
              silent: () => {
                discard()
                if (dashboard) return
                if (lookup.hash === initialHash) silentUrl = src
                note.textContent = dashboardLabel + " не ответил"
                if (studioHttpsPort) {
                  const link = element("a", "Открыть Studio по HTTPS")
                  link.href = `https://${location.hostname}:${studioHttpsPort}/app/`
                  note.append(". ", link)
                }
                data.before(note)
              },
            })
            loading = candidate
            data.before(frame)
          }
          refresh()
          renderData()
        }
      } catch (e: unknown) {
        note.textContent = message(e)
      }
    }

    const button = toolbar.insert(0, { itemId: "dashboardApp", text: dashboardLabel, handler: open })
    let revision = 0
    async function update() {
      const seq = ++revision
      const visual = studio.selected(form)
      button.setVisible(Boolean(visual))
      if (!visual) return
      button.setText(dashboardLabel)
      try {
        const node = studio.tableNode(visual)
        if (!node) return
        const lookup = lookupResponse(await post("lookup", await studio.binding(tab(), form, node)))
        if (seq === revision && !view.destroyed) button.setText(lookup.hash ? dashboardLabel : "Создать dashboard")
      } catch {
        /* Opening the button reports the service error in the tab. */
      }
    }
    studio.listen(view, update, () => {
      revision++
      remove()
    })
    update()
  }
  views(install)
}
