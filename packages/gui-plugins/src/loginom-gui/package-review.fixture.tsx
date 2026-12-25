import type { PackageReviewReport } from "@loginom-ai-agent/loginom-agent/package-review"
import { OpenCode, type SessionPromptInput } from "@opencode/client/promise"
import { createData } from "@opencode/client/solid"
import { Slot, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import type { Entry } from "@opencode/plugin/gui/host"
import { createSignal } from "solid-js"
import definition from "./index"
import { PackageReviewCard } from "./package-review"
import { reviewRounds, type ReviewRound } from "./package-review-machine"

const report: PackageReviewReport = {
  version: 1,
  inspectedIn: "headless-browser",
  packagePath: "/user/Продажи.lgp",
  packageName: "Продажи.lgp",
  summary: "Ветка по городам зависит от неподключённого источника. Ветви регионов и городов повторяют отбор периода.",
  exportsPresent: [{ label: "Выгрузка отчёта по продажам", module: "Продажи" }],
  findings: [
    {
      id: "period",
      category: "error",
      kind: "decision",
      group: "total",
      severity: "high",
      title: "Считать 31 марта целиком?",
      evidence: "Условие отбора задано датой без времени.",
      nodes: [{ label: "Период итогового отчёта", module: "Продажи" }],
      approaches: [
        { id: "days", label: "Да, весь день", description: "Включить все продажи за 31 марта.", recommended: true },
        { id: "keep", label: "Оставить как есть", description: "Не менять условие.", keep: true },
      ],
    },
    {
      id: "missing-source-link",
      category: "error",
      group: "total",
      severity: "high",
      title: "Не подключён справочник городов",
      evidence: "У узла «Соединение с городами» вход «Справочник» пуст. Импорт «Справочник городов» расположен в том же модуле.",
      nodes: [{ label: "Соединение с городами", module: "Продажи" }, { label: "Справочник городов", module: "Продажи" }],
      approaches: [{
        id: "connect-city-directory",
        label: "Подключить справочник к соединению",
        description: "Связать справочник со входом и проверить ключ города в результате соединения.",
        recommended: true,
      }],
    },
    {
      id: "duplicate-date-filter",
      category: "structure",
      group: "future",
      severity: "medium",
      title: "Повторяется фильтр по дате продажи",
      evidence: "Узлы «Регионы» и «Города» читают один импорт. В обоих узлах задан интервал с 1 января по 31 марта 2026 года.",
      nodes: [{ label: "Регионы", module: "Продажи" }, { label: "Города", module: "Продажи" }],
      approaches: [
        {
          id: "shared-filter",
          label: "Вынести общий фильтр до разветвления",
          description: "Отобрать строки один раз после импорта и раздать результат в обе ветви.",
          recommended: true,
        },
        {
          id: "submodel",
          label: "Упаковать ветку в подмодель",
          description: "Выделить повторяющуюся подготовку в подмодель с входом продаж и выходом отобранных строк.",
        },
        {
          id: "date-variables",
          label: "Вынести даты в переменные сценария",
          description: "Привязать условия обоих фильтров к общей паре переменных периода.",
        },
      ],
    },
    {
      id: "hardcoded-dates",
      category: "structure",
      group: "future",
      severity: "medium",
      title: "Границы отчётного периода заданы вручную",
      evidence: "В ветке итогового отчёта нижняя и верхняя границы периода сохранены как значения в условии отбора.",
      nodes: [{ label: "Период итогового отчёта", module: "Продажи" }],
      approaches: [{
        id: "report-period",
        label: "Добавить параметры отчётного периода",
        description: "Оставить текущие даты значениями по умолчанию и связать условие с параметрами сценария.",
      }],
    },
    {
      id: "generic-node-name",
      category: "readability",
      group: "reading",
      severity: "low",
      title: "Имя «Узел14» скрывает назначение узла",
      evidence: "Узел группирует продажи по регионам и рассчитывает сумму поля «Выручка».",
      nodes: [{ label: "Узел14", module: "Продажи" }],
      approaches: [{
        id: "rename-revenue-grouping",
        label: "Переименовать в «Выручка по регионам»",
        description: "Обновить подпись узла, сохранив настройки группировки.",
      }],
    },
    {
      id: "discounts",
      category: "readability",
      kind: "note",
      group: "reading",
      severity: "low",
      title: "Порядок скидок читается только по формуле",
      evidence: "Три условия подряд в одном выражении, подписи нет.",
      nodes: [{ label: "Цена со скидкой", module: "Продажи" }],
      approaches: [{
        id: "table",
        label: "Собрать скидки в таблицу",
        description: "Вынести условия в таблицу, которую можно править отдельно.",
      }],
    },
    {
      id: "shared-folder",
      category: "structure",
      kind: "note",
      group: "future",
      severity: "low",
      title: "Отчёт сохраняется в общую папку",
      evidence: "Узел выгрузки пишет в /shared.",
      nodes: [{ label: "Выгрузка отчёта по продажам", module: "Продажи" }],
      approaches: [{
        id: "ask",
        label: "Попросите администратора закрыть папку",
        description: "Права на папку меняет администратор сервера.",
        keep: true,
      }],
    },
  ],
}

export function packageReviewCardFixture() {
  const sessionID = "ses_package_review"
  const directory = "/repo"
  let session: MountedSession | undefined
  const [rounds, setRounds] = createSignal<ReviewRound[]>([])

  const client = OpenCode.make({
    baseUrl: "http://127.0.0.1:4096",
    fetch: Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      const url = new URL(request.url)

      if (request.method === "POST" && url.pathname === `/api/session/${sessionID}/prompt`) {
        const body: Omit<SessionPromptInput, "sessionID"> = await request.json()

        // As the conversation does: the prompt joins it, and the agent starts on it.
        setTimeout(() => setRounds(reviewRounds([
          { id: "msg_package_review", type: "assistant" },
          { id: body.id ?? "msg_fix", type: "user", metadata: body.metadata },
        ], "msg_package_review")))

        return Response.json({
          data: {
            id: body.id,
            sessionID,
            time: { created: Date.now() },
            type: "user",
            payload: { text: body.text, metadata: body.metadata },
            delivery: "steer",
          },
        })
      }

      throw Error(`Unexpected request for ${url.pathname}`)
    }, { preconnect() {} }),
  })

  const setup: Plugin.Setup<typeof definition> = (ctx) => {
    session = {
      key: `sidecar\n${sessionID}`, id: sessionID, tab: sessionID, pending: false, location: undefined,
      visit: {}, directory, project: undefined, listedProject: undefined, local: true, background: [],
      server: {
        id: "sidecar", name: "Fixture", url: "http://127.0.0.1:4096", client, builtin: true, local: true,
        compatible: true, connected: true,
        data: createData({ api: () => client, directory, event: { on: () => () => {}, listen: () => () => {} } }),
      },
    }

    ctx.add(Slot, {
      at: "window.bottom",
      render: () => session && (
        <div class="mx-auto w-full min-w-0 max-w-4xl p-3">
          <PackageReviewCard session={session} report={report} turnID="msg_package_review" rounds={rounds()} running={rounds().length > 0} />
        </div>
      ),
    })
  }

  const plugin: Entry = { ...definition, id: "package-review-test", windowEntry: async () => ({ default: setup }) }

  return {
    plugin,
    sessions: () => ({ list: () => session ? [session] : [], current: () => session }),
  }
}
