import { Format } from "@loginom-ai-agent/loginom-host/runner-rpc"
import type { RpcHandlers } from "@opencode/plugin/effect/rpc"
import type { StorageDomain } from "@opencode/plugin/effect/storage"
import { Rpc } from "@opencode/schema/rpc"
import { Effect, Schema, Semaphore } from "effect"

export const nameLimit = 60

export const summaryLimit = 160

export const instructionsLimit = 2_000

// Earlier browser builds also used the UUID helper's hexadecimal fallback on insecure origins.
const ID = Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{1,32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu))

export const OwnAction = Schema.Struct({
  id: ID,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(nameLimit)),
  summary: Schema.String.check(Schema.isMaxLength(summaryLimit)),
  formats: Schema.Array(Format).check(Schema.isMaxLength(3)),
  instructions: Schema.String.check(Schema.isMaxLength(instructionsLimit)),
})

export type OwnAction = typeof OwnAction.Type

const Actions = Schema.Array(OwnAction)

const Inventory = Schema.Struct({ enabled: Schema.Boolean, actions: Actions })

export type OwnActionInventory = typeof Inventory.Type

const Change = Schema.Union([
  Schema.Struct({ type: Schema.Literal("create"), action: OwnAction }),
  Schema.Struct({ type: Schema.Literal("edit"), before: OwnAction, action: OwnAction }),
  Schema.Struct({ type: Schema.Literal("delete"), id: ID }),
  Schema.Struct({ type: Schema.Literal("import"), actions: Actions }),
])

export type OwnActionChange = typeof Change.Type

const standard = Schema.toStandardSchemaV1

export const OwnActionsRpc = Rpc.define({
  id: "loginom.own-actions",
  methods: {
    list: { input: standard(Schema.Struct({})), output: standard(Inventory) },
    change: {
      input: standard(Change),
      output: standard(Inventory),
      errors: { disabled: standard(Schema.Undefined), stale: standard(Schema.Undefined) },
    },
  },
  events: {},
})

const key = "own-documentation-actions"

// Deleted identifiers keep an old window's migration or a retried create from restoring an action.
const records = Schema.decodeUnknownSync(Schema.Record(ID, Schema.NullOr(OwnAction)))

const same = Schema.toEquivalence(OwnAction)

export function ownActionHandlers(input: {
  storage: StorageDomain
  enabled: Effect.Effect<boolean>
  lock: Semaphore.Semaphore
}) {
  const load = input.storage.get(key).pipe(Effect.map((value) => (value === undefined ? {} : records(value))))

  const inventory = (saved: ReturnType<typeof records>) => ({
    enabled: true,
    actions: Object.values(saved).filter((entry) => entry !== null),
  })

  const persist = (next: ReturnType<typeof records>) => input.storage.set(key, next).pipe(Effect.as(inventory(next)))

  return {
    list: () =>
      Effect.gen(function* () {
        if (!(yield* input.enabled)) return { enabled: false, actions: [] }
        return inventory(yield* load)
      }),
    change: (change, call) =>
      input.lock.withPermit(
        Effect.gen(function* () {
          if (!(yield* input.enabled)) return yield* Effect.fail(call.error("disabled", "Own actions are disabled"))
          const current = yield* load

          if (change.type === "import") {
            const missing = change.actions.filter((action) => !Object.hasOwn(current, action.id))
            if (!missing.length) return inventory(current)
            return yield* persist({ ...current, ...Object.fromEntries(missing.map((action) => [action.id, action])) })
          }

          if (change.type === "delete") {
            if (!current[change.id]) return inventory(current)
            return yield* persist({ ...current, [change.id]: null })
          }

          const action = change.action
          const previous = current[action.id]
          if (previous && same(previous, action)) return inventory(current)

          if (change.type === "edit" ? !previous || !same(previous, change.before) : previous !== undefined)
            return yield* Effect.fail(call.error("stale", "The action changed or was deleted"))

          return yield* persist({ ...current, [action.id]: action })
        }),
      ),
  } satisfies RpcHandlers<typeof OwnActionsRpc>
}
