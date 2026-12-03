import { createSignal, untrack } from "solid-js"
import {
  initialSidebarAction,
  transitionSidebarAction,
  type SidebarActionEvent,
  type SidebarActionIssue,
} from "./machine"
import { SidebarActionError, type createSidebarOperations } from "./sidebar-operations"

type Operations = ReturnType<typeof createSidebarOperations>
type Outcome = Extract<Awaited<ReturnType<Operations["execute"]>>, { type: string }>

export function createSidebarActionController(input: {
  operations: Operations
  notify(issue: SidebarActionIssue): void
  moved(outcome: Outcome): void
}) {
  const [state, setState] = createSignal(initialSidebarAction)

  function dispatch(event: SidebarActionEvent) {
    const current = untrack(state)
    const { state: next, effects } = transitionSidebarAction(current, event)

    if (next !== current) setState(next)

    for (const effect of effects) {
      switch (effect.type) {
        case "count":
          void input.operations.count(effect.id).then(
            (count) => dispatch({ type: "counted", attempt: effect.attempt, count }),
            (cause: unknown) => dispatch({ type: "counted", attempt: effect.attempt, issue: message(cause) }),
          )
          break
        case "execute":
          void input.operations.execute(effect.action).then(
            (outcome) => {
              dispatch({ type: "completed", attempt: effect.attempt })
              if (outcome) input.moved(outcome)
            },
            (cause: unknown) => dispatch({ type: "completed", attempt: effect.attempt, issue: message(cause) }),
          )
          break
        case "notify":
          input.notify(effect.issue)
          break
      }
    }
  }

  return { state, dispatch }
}

function message(cause: unknown): SidebarActionIssue {
  return cause instanceof SidebarActionError ? cause.issue : "actionFailed"
}
