import type { WriteCallRef } from "@loginom-ai-agent/loginom-host/step-state"
import { createKeyed, createLatest, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, onIdle } from "@opencode/plugin/gui/builtin"
import { createMemo, createSignal, lazy, onCleanup, Show, Suspense } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type definition from "../index"
import { WriteOutcomeRpc } from "./contracts"
import { checkedOperation, currentRecovery, failureKey, recoveryHistory, shownWhileBusy, type Failure, type State } from "./machine"
import { readRecoveryHistory, readRetryOrigins } from "./retry-origin"

export function registerStepFailure(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  const Block = lazy(() => import("./block"))
  const [outcomes, setOutcome] = createStore<{ [session: string]: State | undefined }>({})
  const [acceptanceVersion, setAcceptanceVersion] = createSignal(0)
  const refresh = () => setAcceptanceVersion((version) => version + 1)
  const channel = "BroadcastChannel" in window ? new BroadcastChannel("loginom.write-outcome") : undefined
  channel?.addEventListener("message", refresh)
  window.addEventListener("focus", refresh)
  onCleanup(() => {
    channel?.close()
    window.removeEventListener("focus", refresh)
  })

  const [histories, setHistory] = createStore<{
    [session: string]: {
      history: () => ReturnType<typeof recoveryHistory>
      isAccepted: (failure: Failure) => boolean
    } | undefined
  }>({})

  const stateFor = (key: string, failure: Failure): State => {
    const state = outcomes[`${key}\n${failureKey(failure)}`]

    if (failure.kind === "write" && failure.reaccept &&
      histories[key]?.isAccepted(failure))
      return { kind: "idle", check: { kind: "resolved_by_user", operationId: failure.operationId } }

    return state ?? { kind: "idle" }
  }

  onCleanup(onIdle(() => void Block.preload()))

  ctx.add(BuiltinSlot, {
    at: "session.timeline.end",
    render(input) {
      const messages = () => input.session.server.data.session.message.list(input.session.id)
      const hasOlder = () => input.session.server.data.session.message.more(input.session.id)

      const olderRequest = createMemo(
        () => {
          const session = input.session

          if (!input.active || !session.server.connected || !hasOlder()) return

          return { key: session.key, sessionID: session.id, client: session.server.client }
        },
        undefined,
        {
          equals: (left, right) => left?.key === right?.key && left?.client === right?.client,
        },
      )

      const older = createLatest(olderRequest, async (target, signal) => ({
        owns: () => target.key === input.session.key && target.client === input.session.server.client,
        messages: await readRecoveryHistory(target.client, target.sessionID, signal),
      }))

      const preceding = () => {
        const fetched = older.latest

        return hasOlder() && fetched?.owns() ? fetched.messages : undefined
      }

      const local = createMemo(() => recoveryHistory(messages(), undefined, preceding()))

      const request = createMemo(
        () => {
          const origins = local().missing
          const session = input.session

          if (!input.active || !session.server.connected || !origins.length) return

          return {
            key: session.key,
            sessionID: session.id,
            client: session.server.client,
            origins,
            signature: JSON.stringify(origins),
          }
        },
        undefined,
        {
          equals: (left, right) =>
            left?.key === right?.key && left?.client === right?.client && left?.signature === right?.signature,
        },
      )

      const evidence = createLatest(request, async (target, signal) => ({
        owns: () => target.key === input.session.key && target.client === input.session.server.client,
        origins: await readRetryOrigins(target.client, target.sessionID, target.origins, signal),
      }))

      const pendingHistory = createMemo(() => {
        const fetched = evidence.latest

        return fetched?.owns() && fetched.origins.size
          ? recoveryHistory(messages(), fetched.origins, preceding())
          : local()
      })

      const hasWritesToRecover = createMemo(() => pendingHistory().writes.some((failure) => failure.contents))

      const acceptanceRequest = createMemo(
        () => {
          const session = input.session

          if (!input.active || !session.server.connected || !session.server.data.session.get(session.id) ||
            !hasWritesToRecover()) return

          return { session, client: session.server.client, version: acceptanceVersion() }
        },
        undefined,
        { equals: (left, right) => left?.session === right?.session && left?.client === right?.client && left?.version === right?.version },
      )

      const acceptance = createLatest(acceptanceRequest, async ({ session, client }, signal) => ({
        owns: () => session === input.session && client === session.server.client &&
          !!session.server.data.session.get(session.id),
        snapshot: await client.rpc(WriteOutcomeRpc).acceptedCalls(
          { sessionID: session.id },
          {
            signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
            location: session.location,
            headers: { "x-opencode-session": session.id },
          },
        ),
      }))

      const journal = () => {
        const result = acceptance.latest

        return result?.owns() ? result.snapshot : undefined
      }

      const accepted = createMemo(() => journal()?.acceptedCalls.filter((call) => call.sessionID === input.session.id) ?? [])

      const isAccepted = (failure: Failure) => accepted().some((call) =>
        call.callID === failure.id && call.messageID === failure.messageID)

      const history = createMemo(() => {
        const confirmations = journal()?.confirmedAcceptances

        if (!accepted().length && !confirmations?.length) return pendingHistory()

        const fetched = evidence.latest

        return recoveryHistory(messages(), fetched?.owns() ? fetched.origins : undefined, preceding(),
          isAccepted, confirmations)
      })

      createKeyed(
        () => input.session.key,
        (key) => {
          setHistory(key, { history, isAccepted })
          onCleanup(() => {
            if (histories[key]?.history === history) setHistory(key, undefined)
          })
        },
      )

      const current = createMemo(() => {
        const key = input.session.key

        return currentRecovery(history(), (failure) => stateFor(key, failure))
      })

      const currentKey = () => {
        const value = current()

        return value ? failureKey(value.failure) : undefined
      }

      return (
        <Show when={currentKey()} keyed>
          {(id) => {
            const initial = current()

            if (!initial) return

            const active = () => {
              const value = current()

              return value && failureKey(value.failure) === id ? value : initial
            }

            const key = input.session.key

            return (
              <Suspense>
                <Block
                  failure={active().failure}
                  retry={active().retry}
                  session={input.session}
                  active={input.active}
                  busy={input.busy}
                  shownWhileBusy={shownWhileBusy(history(), active(), stateFor(key, active().failure))}
                  state={stateFor(key, active().failure)}
                  readingAcceptances={acceptance.loading}
                  accepted={() => {
                    refresh()
                    channel?.postMessage(null)
                  }}
                  update={(state) => {
                    const { failure } = active()
                    const result = checkedOperation(failure, state)

                    const next: State = failure.kind === "write" && failure.reaccept && result?.kind === "resolved_by_user"
                      ? { kind: "idle" }
                      : state

                    setOutcome(
                      produce((draft) => {
                        draft[`${key}\n${id}`] = next
                      }),
                    )
                  }}
                />
              </Suspense>
            )
          }}
        </Show>
      )
    },
  })

  function Attention(props: { server?: string; sessionID?: string; busy: boolean }) {
    const attention = createMemo(() => {
      const id = props.sessionID
      const server = props.server && ctx.servers.get(props.server)

      if (!server || !id) return false
      const key = `${server.id}\n${id}`

      const history = histories[key]?.history() ?? recoveryHistory(server.data.session.message.list(id))
      const current = currentRecovery(history, (failure) => stateFor(key, failure))

      if (!current) return false

      const state = stateFor(key, current.failure)
      const check = checkedOperation(current.failure, state)?.kind

      return (
        check !== "applied" &&
        check !== "released" &&
        check !== "resolved_by_user" &&
        (!props.busy || shownWhileBusy(history, current, state))
      )
    })

    return (
      <Show when={attention()}>
        <span
          role="img"
          aria-label={ctx.t("failure.attention")}
          title={ctx.t("failure.attention")}
          class="size-1.5 shrink-0 rounded-full bg-v2-state-fg-warning"
        />
      </Show>
    )
  }

  ctx.add(BuiltinSlot, {
    at: "session.sidebar.status",
    render: (input) => <Attention {...input} />,
  })

  return {
    Attention,
    contentsToCheck(sessionKey: string) {
      const session = histories[sessionKey]

      if (!session) return

      return session.history().writes.find((failure) => {
        if (!failure.contents || failure.reaccept || failure.step?.outcome === "not_applied" || session.isAccepted(failure))
          return false

        const check = checkedOperation(failure, stateFor(sessionKey, failure))

        return check === undefined || check.kind === "unknown"
      })?.contents
    },
    writeAccepted(sessionKey: string, call: typeof WriteCallRef.Type) {
      const session = histories[sessionKey]

      if (!session) return false

      const failure = session.history().writes.find((write) => write.messageID === call.messageID && write.id === call.callID)

      return !!failure && (session.isAccepted(failure) ||
        checkedOperation(failure, stateFor(sessionKey, failure))?.kind === "resolved_by_user")
    },
    confirmed: (sessionKey: string, id: string) => histories[sessionKey]?.history().confirmed.has(id) === true,
  }
}
