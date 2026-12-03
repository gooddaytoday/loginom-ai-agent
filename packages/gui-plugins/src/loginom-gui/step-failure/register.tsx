import { createKeyed, createLatest, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, onIdle } from "@opencode/plugin/gui/builtin"
import { createMemo, lazy, onCleanup, Show, Suspense } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type definition from "../index"
import { checkedOperation, currentRecovery, matchesAcceptedCall, recoveryHistory, pending, type Failure, type State } from "./machine"
import { readRecoveryHistory, readRetryOrigins } from "./retry-origin"

function failureKey(failure: Failure) {
  return failure.kind === "write" ? `write:${failure.operationId}` : `read:${failure.id}`
}

export function registerStepFailure(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  const Block = lazy(() => import("./block"))
  const [outcomes, setOutcome] = createStore<{ [session: string]: State | undefined }>({})
  const acceptedFileConflicts = ctx.stores.acceptedFileConflicts

  const [histories, setHistory] = createStore<{
    [session: string]: (() => ReturnType<typeof recoveryHistory>) | undefined
  }>({})

  const stateFor = (key: string, failure: Failure): State => {
    const state = outcomes[`${key}\n${failureKey(failure)}`]

    if (state) return state

    if (failure.kind === "write" && failure.reaccept &&
        acceptedFileConflicts.value[key]?.some((call) => matchesAcceptedCall(call, failure)))
      return { kind: "idle", check: { kind: "resolved_by_user", operationId: failure.operationId } }

    return { kind: "idle" }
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

      const history = createMemo(() => {
        const fetched = evidence.latest

        return fetched?.owns() && fetched.origins.size
          ? recoveryHistory(messages(), fetched.origins, preceding())
          : local()
      })

      const current = createMemo(() => {
        const key = input.session.key

        return currentRecovery(history(), (failure) => stateFor(key, failure))
      })

      const currentKey = () => {
        const value = current()

        return value ? failureKey(value.failure) : undefined
      }

      createKeyed(
        () => input.session.key,
        (key) => {
          setHistory(key, () => history)
          onCleanup(() => {
            if (histories[key] === history) setHistory(key, undefined)
          })
        },
      )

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
                  state={stateFor(key, active().failure)}
                  update={(state) => {
                    const { failure } = active()

                    // Host accepts the original write ID. Keep the identity of this conflict for reload.
                    if (failure.kind === "write" && failure.reaccept &&
                        checkedOperation(failure, state)?.kind === "resolved_by_user") {
                      acceptedFileConflicts.update((draft) => {
                        const calls = draft[key] ??= []

                        if (!calls.some((call) => matchesAcceptedCall(call, failure)))
                          calls.push({ messageID: failure.messageID, callID: failure.id })
                      })
                    }

                    setOutcome(
                      produce((draft) => {
                        draft[`${key}\n${id}`] = state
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

      const history = histories[key]?.() ?? recoveryHistory(server.data.session.message.list(id))
      const current = currentRecovery(history, (failure) => stateFor(key, failure))

      if (!current) return false

      const state = stateFor(key, current.failure)
      const check = checkedOperation(current.failure, state)?.kind

      return (
        check !== "applied" &&
        check !== "released" &&
        check !== "resolved_by_user" &&
        (current.failure.kind === "write" || !props.busy || !!current.retry || pending(state))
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
      const history = histories[sessionKey]?.()

      return history?.writes.find((failure) => {
        if (!failure.contents || failure.reaccept || failure.step?.outcome === "not_applied") return false
        const check = checkedOperation(failure, stateFor(sessionKey, failure))

        return check === undefined || check.kind === "unknown"
      })?.contents
    },
    acceptedCalls(sessionKey: string) {
      const writes = histories[sessionKey]?.().writes ?? []

      return writes
        .filter((failure) => checkedOperation(failure, stateFor(sessionKey, failure))?.kind === "resolved_by_user")
        .map((failure) => ({ messageID: failure.messageID, callID: failure.id }))
    },
    confirmed: (sessionKey: string, id: string) => histories[sessionKey]?.().confirmed.has(id) === true,
  }
}
