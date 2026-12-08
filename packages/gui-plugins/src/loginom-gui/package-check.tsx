import {
  checkToolName,
  maxCheckFileBytes,
  type CheckGoal,
  type CheckReport,
  type CheckRun,
} from "@loginom-ai-agent/loginom-host/package-check-rpc"
import { Runner, waitForRunner } from "@loginom-ai-agent/loginom-host/runner-rpc"
import type { OpenCodeClient } from "@opencode/client/promise"
import { LONG_REQUEST_HEADER } from "@opencode/client/promise/api"
import { createKeyed, createLatest, usePlugin } from "@opencode/plugin/gui"
import { getDirectory, getFilename } from "@opencode/util/path"
import { Option } from "effect"
import { createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { PackagePicker, type PackageInput } from "./contract"
import type definition from "./index"
import { PackageCheckResult, readCheckReport } from "./package-check-result"
import { profileDirectory, profileService } from "./profile-service"
import {
  notice,
  result,
  runningChat,
  step,
  transition,
  type CheckConversation,
  type Event,
  type State,
} from "./package-check/machine"
import type { CheckedFinding } from "./package-schema/contract"

export type { CheckConversation } from "./package-check/machine"

const steps = ["docs.parameters", "docs.access", "docs.execution", "docs.result"] as const

const goals: readonly CheckGoal[] = ["structure", "repetition", "names"]

function reportFrom(history: Awaited<ReturnType<OpenCodeClient["session"]["context"]>>, latestTurn: boolean) {
  for (const message of history.toReversed()) {
    if (latestTurn && message.type === "user") break

    if (message.type !== "assistant") continue

    for (const part of message.content.toReversed()) {
      if (
        part.type !== "tool" ||
        part.name !== checkToolName ||
        part.state.status !== "completed" ||
        part.executed === true
      )
        continue
      const report = readCheckReport(part.state.metadata?.packageCheck)

      if (Option.isSome(report)) return report.value
    }
  }
}

async function waitForCheckReport(client: OpenCodeClient, sessionID: string, latestTurn: boolean, signal: AbortSignal) {
  const observation = AbortSignal.any([signal, AbortSignal.timeout(300_000)])
  const input = { sessionID }

  // A proxy may close an idle HTTP request while the admitted conversation continues.
  // Only repeat observations of this session. Its wizard prompt has already been delivered.
  do {
    const idle = await client.experimental.session.wait(input, {
      signal: observation,
      headers: { [LONG_REQUEST_HEADER]: "1" },
    }).then(() => true, () => false)

    signal.throwIfAborted()

    const history = await client.session.context(input, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    }).catch(() => undefined)

    signal.throwIfAborted()
    const report = history && reportFrom(history, latestTurn)

    if (report || (history && (idle || history.at(-1)?.type === "idle"))) return report

    if (observation.aborted) return
    await new Promise<void>((resolve) => setTimeout(resolve, 1_000))
  } while (!observation.aborted)
}

export default function PackageCheck(props: {
  source?: PackageInput
  candidate?: CheckConversation
  show: (conversation: CheckConversation, finding: CheckedFinding) => void
  improve: (conversation: CheckConversation, report: CheckReport) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const { t, ui } = ctx
  const picker = ctx.use(PackagePicker)
  const [source, setSource] = createSignal<PackageInput>()
  const [goal, setGoal] = createSignal<CheckGoal>("structure")
  const [selection, setSelection] = createSignal("")
  const [state, setState] = createSignal<State>({ kind: "parameters" })

  const server = () => {
    const item = source()

    if (item?.kind === "loginom") return ctx.servers.get(item.connection.server)

    if (item?.kind === "path") return ctx.servers.get(item.server)

    return profileService(ctx)
  }

  const lifetime = new AbortController()
  let fileInput: HTMLInputElement | undefined
  const dispatch = (event: Event) => setState((current) => transition(current, event))
  onCleanup(() => {
    dispatch({ type: "dispose" })
    lifetime.abort()
  })
  createKeyed(() => props.source, setSource)

  const panel = () => state().kind
  const currentStep = () => step(state())

  const name = () => {
    const item = source()

    if (item?.kind === "loginom") return item.package.name

    if (item?.kind === "file") return item.file.name

    return item?.name
  }

  const models = createLatest(
    () => panel() === "access" && server(),
    async (target, signal) => {
      const result = await target.client.model.list(
        { types: ["chat"] },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
      )

      return { server: target.id, entries: result.data }
    },
  )

  const options = () => {
    const latest = models.latest

    if (latest?.server === server()?.id && !models.loading && !models.error) return latest?.entries
  }

  const modelKey = (entry: { providerID: string; id: string }) => `${entry.providerID}/${entry.id}`
  const model = () => options()?.find((entry) => modelKey(entry) === selection())

  function chooseLoginom() {
    const available = picker()

    if (available.status !== "active") return
    available.value.open({ id: "check-package", title: t("check.title"), run: setSource })
  }

  function conversation(target: CheckConversation) {
    ctx.tabs.open({ server: target.server.id, id: target.id }, { focus: true })
  }

  async function check() {
    const target = server()
    const item = source()
    const chosen = model()
    const candidate = props.candidate

    if (!target || !item || !chosen || panel() !== "access") return

    const attempt = new AbortController()
    const signal = AbortSignal.any([attempt.signal, lifetime.signal])
    const request = (timeout: number) => ({ signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) })
    const checkGoal = goal()
    dispatch({ type: "start", controller: attempt })

    try {
      const directory = await profileDirectory(target, request(15_000).signal)

      if (!directory) throw Error("PACKAGE_CHECK_LOCATION_UNAVAILABLE")
      const location = { directory }
      const runner = target.client.rpc(Runner)
      const readiness = request(5_000)
      await waitForRunner(() => runner.ready({}, { location, ...readiness }), readiness.signal)
      let checked: CheckRun["source"]

      if (item.kind === "loginom") {
        if (item.connection.server !== target.id) throw Error("PACKAGE_CHECK_CONNECTION_CHANGED")
        checked = { kind: item.kind, path: item.package.path, generation: item.connection.generation }
      } else {
        if (item.kind === "file" && item.file.size > maxCheckFileBytes) throw Error("PACKAGE_CHECK_SOURCE_INVALID")

        const bytes =
          item.kind === "file"
            ? new Uint8Array(await item.file.arrayBuffer())
            : await target.client.file.read(
                { path: getFilename(item.path), location: { directory: getDirectory(item.path) } },
                request(30_000),
              )

        if (!bytes?.length || bytes.length > maxCheckFileBytes) throw Error("PACKAGE_CHECK_SOURCE_INVALID")
        checked = {
          kind: "file",
          name: item.kind === "file" ? item.file.name : item.name,
          content: Uint8Array.from(bytes).toBase64(),
        }
      }

      signal.throwIfAborted()

      const start = (sessionID: string, directory: string) => runner.startCheck(
        { sessionID, source: checked, ...(checked.kind === "loginom" && { trial: true as const }), goal: checkGoal, locale: ctx.locale.locale().startsWith("ru") ? "ru" : "en" },
        { location: { directory }, ...request(160_000) },
      )

      let run: CheckConversation | undefined

      if (checked.kind === "loginom" && candidate?.server.id === target.id) {
        const current = await target.client.session.get({ sessionID: candidate.id }, request(15_000)).catch(() => undefined)

        if (current?.model?.providerID === chosen.providerID && current.model.id === chosen.id &&
            (await start(candidate.id, candidate.directory)).granted) run = candidate
      }

      const reused = !!run

      if (run) dispatch({ type: "created", attempt, conversation: run })
      else {
        signal.throwIfAborted()

        const session = await target.client.session.create(
          { title: `${t("check.title")} · ${name()}`, agent: "build", location, model: chosen },
          request(15_000),
        )

        run = { id: session.id, server: target, directory }
        signal.throwIfAborted()
        dispatch({ type: "created", attempt, conversation: run })

        if (!(await start(run.id, run.directory)).granted) throw Error("PACKAGE_CHECK_SCOPE_DENIED")
      }

      signal.throwIfAborted()
      dispatch({ type: "admitted", attempt })
      const report = await waitForCheckReport(target.client, run.id, reused, signal)

      dispatch({ type: "finished", attempt, report })
    } catch {
      dispatch({ type: "failed", attempt })
    }
  }

  async function stop() {
    const previous = state()
    const current = dispatch({ type: "stop" })

    if (current === previous || current.kind !== "stopping") return

    const { attempt, conversation: run } = current
    attempt.abort()

    const stopped = await run?.server.client.session
      .interrupt(
        { sessionID: run.id, resume: false },
        { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]) },
      )
      .then(
        () => true,
        () => false,
      )

    dispatch({ type: "interrupted", attempt, confirmed: stopped !== false })
  }

  return (
    <section class="mx-auto h-full min-h-0 w-full max-w-3xl overflow-y-auto px-4 py-5 text-text-base sm:px-8 sm:py-8">
      <h1 class="text-20-medium text-text-strong">{t("check.title")}</h1>
      <ol class="my-6 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label={t("docs.steps")}>
        <For each={steps}>
          {(step, index) => (
            <li
              aria-current={currentStep() === index() ? "step" : undefined}
              class="rounded-md border border-border-weak-base px-2 py-2"
              classList={{ "bg-surface-base-hover font-semibold": currentStep() === index() }}
            >
              {index() + 1}. {t(step)}
            </li>
          )}
        </For>
      </ol>
      <Switch>
        <Match when={panel() === "parameters"}>
          <div class="flex flex-col gap-4">
            <fieldset class="flex min-w-0 flex-wrap items-center gap-2">
              <legend class="mb-2 font-medium">{t("check.package")}</legend>
              <Show when={name()}>
                {(filename) => (
                  <p class="w-full break-words">
                    {filename()} · {t(source()?.kind === "loginom" ? "packages.fromLoginom" : "packages.fromComputer")}
                  </p>
                )}
              </Show>
              <ui.Button onClick={chooseLoginom} disabled={picker().status !== "active"}>
                {t("packages.fromLoginom")}
              </ui.Button>
              <ui.Button onClick={() => fileInput?.click()}>{t("packages.fromComputer")}</ui.Button>
              <input
                ref={fileInput}
                hidden
                type="file"
                accept=".lgp"
                aria-label={t("packages.fromComputer")}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0]

                  if (file) setSource({ kind: "file", file })
                }}
              />
            </fieldset>
            <label class="flex flex-col gap-1">
              <span class="font-medium">{t("check.goal")}</span>
              <select
                class="rounded-md border border-border-weak-base bg-background-base p-2"
                value={goal()}
                onChange={(event) => {
                  const value = goals.find((item) => item === event.currentTarget.value)

                  if (value) setGoal(value)
                }}
              >
                <For each={goals}>{(choice) => <option value={choice}>{t(`check.goal.${choice}`)}</option>}</For>
              </select>
            </label>
            <ui.Button
              class="self-start"
              variant="contrast"
              disabled={!source() || !server()}
              onClick={() => dispatch({ type: "next" })}
            >
              {t("docs.next")}
            </ui.Button>
          </div>
        </Match>
        <Match when={panel() === "access"}>
          <div class="flex flex-col gap-4">
            <dl class="flex flex-col gap-3">
              <div>
                <dt class="font-medium">{t("docs.app")}</dt>
                <dd class="break-words">
                  {t(source()?.kind === "loginom" ? "check.readLoginom" : "check.readFile", { name: name() ?? "" })}
                </dd>
              </div>
              <div>
                <dt class="font-medium">{t("docs.can")}</dt>
                <dd>{t(source()?.kind === "loginom" ? "check.canTrial" : "check.can")}</dd>
              </div>
              <div>
                <dt class="font-medium">{t("docs.cannot")}</dt>
                <dd>{t(source()?.kind === "loginom" ? "check.cannotTrial" : "check.cannot")}</dd>
              </div>
              <div>
                <dt class="font-medium">{t("docs.modelSees")}</dt>
                <dd>{t("check.modelSees")}</dd>
              </div>
            </dl>
            <p class="text-text-weak">{t("docs.oneRun")}</p>
            <label class="flex flex-col gap-1">
              <span class="font-medium">{t("docs.model")}</span>
              <select
                class="rounded-md border border-border-weak-base bg-background-base p-2"
                value={selection()}
                aria-label={t("docs.model")}
                onChange={(event) => setSelection(event.currentTarget.value)}
              >
                <option value="">
                  {t(models.loading ? "docs.modelLoading" : options()?.length ? "docs.chooseModel" : "docs.noModel")}
                </option>
                <For each={options()}>
                  {(entry) => (
                    <option value={modelKey(entry)}>
                      {entry.name} · {entry.providerID}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <div class="flex flex-wrap gap-2">
              <ui.Button onClick={() => dispatch({ type: "back" })}>{t("docs.back")}</ui.Button>
              <ui.Button variant="contrast" disabled={!model() || models.loading} onClick={() => void check()}>
                {t("docs.start")}
              </ui.Button>
            </div>
          </div>
        </Match>
        <Match when={panel() === "running"}>
          <p role="status">{t("check.running")}</p>
          <div class="mt-3 flex flex-wrap gap-2">
            <ui.Button onClick={() => void stop()}>{t("docs.stop")}</ui.Button>
            <Show when={runningChat(state())}>
              {(target) => <ui.Button onClick={() => conversation(target())}>{t("docs.fullChat")}</ui.Button>}
            </Show>
          </div>
        </Match>
        <Match when={panel() === "stopping"}>
          <p role="status">{t("check.stopping")}</p>
        </Match>
        <Match keyed when={result(state())}>
          {(current) => (
            <>
              <PackageCheckResult
                report={current.report}
                t={t}
                show={(finding) => props.show(current.conversation, finding)}
                improve={() => props.improve(current.conversation, current.report)}
              />
              <ui.Button class="mt-3" onClick={() => conversation(current.conversation)}>
                {t("docs.fullChat")}
              </ui.Button>
            </>
          )}
        </Match>
        <Match keyed when={notice(state())}>
          {(current) => (
            <>
              <p role="status">{t(`check.${current.kind}`)}</p>
              <div class="mt-3 flex flex-wrap gap-2">
                <ui.Button onClick={() => dispatch({ type: "back" })}>{t("docs.back")}</ui.Button>
                <Show when={current.conversation}>
                  {(target) => <ui.Button onClick={() => conversation(target())}>{t("docs.fullChat")}</ui.Button>}
                </Show>
              </div>
            </>
          )}
        </Match>
      </Switch>
    </section>
  )
}
