export * as SessionExecution from "./execution.js"

import { Cause, Context, Effect, Exit, FiberMap, Layer } from "effect"
import { SessionStatusEvent } from "@opencode/schema/session-status-event"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { Job } from "../job.js"
import { Instance } from "../instance/service.js"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { SessionEvent } from "./event.js"
import { SessionInbox } from "./inbox.js"
import { SessionHistory } from "./history.js"
import { SessionMessage } from "./message.js"
import { SubagentReport } from "./execution/subagent-report.js"
import { SessionRunCoordinator } from "./run-coordinator.js"
import { SessionRunner } from "./runner/index.js"
import { SessionSchema } from "./schema.js"
import { SessionStore } from "./store.js"
import { toSessionError } from "./to-session-error.js"

export type QueueHold = {
  readonly sessionID: SessionSchema.ID
  readonly token: string
  readonly active: boolean
  readonly inboxID?: SessionMessage.ID
}

export interface Interface {
  /** Snapshots active execution owned by this process. */
  readonly active: Effect.Effect<ReadonlySet<SessionSchema.ID>>
  /** Checks process-local ownership, including interruption cleanup and terminal settlement. */
  readonly isActive: (sessionID: SessionSchema.ID) => Effect.Effect<boolean>
  /** Starts execution while idle or joins the active execution. */
  readonly resume: (
    sessionID: SessionSchema.ID,
    options?: { readonly continuation?: boolean },
  ) => Effect.Effect<void, SessionRunner.RunError>
  /**
   * Registers new work. Queued prompts admitted before a stop wait for success.
   * Those admitted after the stop was accepted can wake a new turn when cleanup finishes.
   */
  readonly wake: (sessionID: SessionSchema.ID, scope?: "queue") => Effect.Effect<void>
  /** Temporarily defer automatic delivery of queued user input. An owner may renew or release its hold. */
  readonly holdQueue?: (input: QueueHold) => Effect.Effect<boolean>
  /**
   * Interrupt active work owned by this process. Idle interruption is a no-op. Resolves once
   * the interruption is accepted; cleanup settles asynchronously in the execution fiber.
   * Returns whether an active execution was interrupted. Compose with `awaitIdle` when
   * settlement matters.
   */
  readonly interrupt: (
    sessionID: SessionSchema.ID,
    options?: {
      readonly resume?: boolean
    },
  ) => Effect.Effect<boolean>
  /** Resolves once this process owns no active execution for the Session. Returns immediately when idle and never starts work. */
  readonly awaitIdle: (sessionID: SessionSchema.ID) => Effect.Effect<void>
}

/** Routes execution from a Session ID to its selected instance's runner. */
export class Service extends Context.Service<Service, Interface>()("@opencode/SessionExecution") {}

type InterruptReason = "user" | "shutdown"

export function terminal(exit: Exit.Exit<void, SessionRunner.RunError>, reason?: InterruptReason) {
  if (Exit.isSuccess(exit)) return { type: "succeeded" as const }
  if (Cause.hasInterrupts(exit.cause)) return { type: "interrupted" as const, reason: reason ?? "shutdown" }
  return { type: "failed" as const, error: toSessionError(Cause.squash(exit.cause)) }
}

/** Process-local execution: drains run in this process using the selected instance. */
export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const store = yield* SessionStore.Service
    const instances = yield* Instance.Service
    const bus = yield* Bus.Service
    const jobs = yield* Job.Service
    const inbox = yield* SessionInbox.Service
    const db = (yield* Database.Service).db
    const reportLifecycle = <A>(sessionID: SessionSchema.ID, effect: Effect.Effect<A>) =>
      effect.pipe(
        Effect.tapCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logError("Failed to publish Session execution lifecycle", cause).pipe(
                Effect.annotateLogs({ sessionID }),
              ),
        ),
        Effect.asVoid,
      )
    // Write-ahead claim: starting records the durable intent that a turn is in flight, in the same
    // transaction as the started event. Terminals release it — except shutdown interruption, which
    // preserves the claim so the next server start resumes the turn. A claim that survives with no
    // terminal is the signature of a process that died without teardown (crash, SIGKILL, eviction);
    // recovery is a property of the database, never of a shutdown hook that may not run.
    const claimOnCommit = (sessionID: SessionSchema.ID) => ({
      commit: () => store.claim(sessionID),
    })
    // The report coordinator is built first so the run coordinator's hooks can use it, while its
    // wake and draining dependencies bind late to the coordinator the hooks belong to.
    const holder: {
      coordinator?: SessionRunCoordinator.Coordinator<SessionSchema.ID, SessionRunner.RunError, InterruptReason>
    } = {}
    const holds = new Map<SessionSchema.ID, Map<string, symbol>>()
    const deferred = new Map<SessionSchema.ID, { ready: boolean }>()
    const expiry = yield* FiberMap.make<string>()

    const resumeDeferred = Effect.fnUntraced(function* (id: SessionSchema.ID) {
      const parked = deferred.get(id)
      if (holds.has(id) || !parked?.ready) return
      const pending = yield* SessionInbox.has(db, id, "queue", "user")

      // A stop or a new turn can supersede this wake during the inbox read.
      if (holds.has(id) || deferred.get(id) !== parked) return
      deferred.delete(id)
      if (pending && holder.coordinator) yield* holder.coordinator.wake(id, "queue")
    })

    const releaseHold = (id: SessionSchema.ID, token: string, expected?: symbol) =>
      SessionInbox.serialized(
        id,
        Effect.sync(() => {
          const owners = holds.get(id)

          if (!owners || (expected !== undefined && owners.get(token) !== expected)) return
          owners.delete(token)
          if (!owners.size) holds.delete(id)
        }),
      ).pipe(Effect.andThen(resumeDeferred(id)))

    const holdQueue = ({ sessionID, token, active, inboxID }: QueueHold) =>
      Effect.uninterruptible(
        active
          ? SessionInbox.serialized(
              sessionID,
              Effect.gen(function* () {
                // Validate an opening edit under the same lock used to promote queued input.
                if (inboxID && !(yield* SessionInbox.has(db, sessionID, "queue", "user", inboxID))) return false

                const owners = holds.get(sessionID) ?? new Map<string, symbol>()
                const ticket = Symbol()

                owners.set(token, ticket)
                holds.set(sessionID, owners)
                yield* FiberMap.run(
                  expiry,
                  `${sessionID}:${token}`,
                  Effect.sleep("30 seconds").pipe(
                    Effect.andThen(releaseHold(sessionID, token, ticket)),
                    Effect.interruptible,
                  ),
                )
                return true
              }),
            )
          : releaseHold(sessionID, token).pipe(Effect.as(true)),
      )

    const subagentReport = SubagentReport.make({
      store,
      jobs,
      inbox,
      wake: (sessionID) =>
        Effect.suspend(() => (holder.coordinator ? holder.coordinator.wake(sessionID) : Effect.void)),
      draining: Effect.suspend<ReadonlySet<SessionSchema.ID>, never, never>(() =>
        holder.coordinator ? holder.coordinator.draining : Effect.succeed(new Set<SessionSchema.ID>()),
      ),
    })
    // Why a Session's execution is being interrupted, read from the coordinator once it exists.
    let interruption: (sessionID: SessionSchema.ID) => InterruptReason | undefined = () => undefined
    const drain = Effect.fnUntraced(function* (
      sessionID: SessionSchema.ID,
      force: boolean,
      continuation?: SessionRunner.Continuation,
      promotable: SessionInbox.Promotable = "input",
      stepped = false,
    ): Effect.fn.Return<void, SessionRunner.RunError> {
      const session = yield* store.get(sessionID)
      if (!session) return yield* Effect.die(new Error(`Session not found: ${sessionID}`))
      const result = yield* SessionRunner.Service.use((runner) =>
        runner.drain({
          sessionID,
          force,
          continuation,
          promotable,
          stepped,
          deferQueuedDelivery: () => {
            if (!holds.has(sessionID)) return false
            deferred.set(sessionID, { ready: false })
            return true
          },
          interruption: () => interruption(sessionID),
        }),
      ).pipe(
        instances.provide(session),
        Effect.tapCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logError("Failed to drain Session", cause).pipe(Effect.annotateLogs({ sessionID })),
        ),
      )
      return yield* SessionRunner.DrainResult.$match(result, {
        Complete: () => Effect.void,
        Moved: (result) => drain(sessionID, false, result.continuation, promotable, result.stepped),
        Reloaded: (result) => drain(sessionID, result.force, result.continuation, promotable, result.stepped),
      })
    })
    const coordinator = yield* SessionRunCoordinator.make<SessionSchema.ID, SessionRunner.RunError, InterruptReason>({
      started: (sessionID) =>
        reportLifecycle(
          sessionID,
          Effect.gen(function* () {
            // Bind before the started publication yields to SQLite so a cancel arriving during
            // that window still matches this generation.
            const before = yield* jobs.currentGeneration(sessionID)
            const event = yield* bus.publish(SessionEvent.Execution.Started, { sessionID }, claimOnCommit(sessionID))
            const bound = before?.running ? before : yield* jobs.currentGeneration(sessionID)
            subagentReport.started(sessionID, {
              startedSeq: event.durable.seq,
              boundGeneration: bound?.running ? bound.generation : undefined,
            })
          }),
        ),
      drain: (sessionID, force, promotable, continuation) =>
        drain(sessionID, force, continuation ? { step: 1 } : undefined, promotable),
      hasSteeringWork: (sessionID) => SessionInbox.has(db, sessionID, "steer"),
      succeededWhileIdle: Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
        const parked = deferred.get(sessionID)

        yield* reportLifecycle(sessionID, bus.publish(SessionStatusEvent.Status, { sessionID, status: { type: "idle" } }))
        if (!parked || deferred.get(sessionID) !== parked) return
        parked.ready = true
        yield* resumeDeferred(sessionID)
      }),
      // One terminal observation per busy period, covering every coalesced drain.
      settled: (sessionID, exit, reason) =>
        reportLifecycle(
          sessionID,
          Effect.gen(function* () {
            const outcome = terminal(exit, reason)
            if (outcome.type !== "succeeded") deferred.delete(sessionID)
            if (outcome.type === "interrupted" && outcome.reason === "shutdown") {
              subagentReport.clear(sessionID)
              // Shutdown keeps the claim and the running Job row for restart continuity.
              yield* bus.publish(SessionEvent.Execution.Interrupted, { sessionID, reason: "shutdown" })
              return
            }
            // Claim the Job generation before cancelling it so the settlement commit owns its outbox row.
            const settlement = yield* subagentReport.prepare(sessionID, outcome)
            if (outcome.type === "interrupted") yield* jobs.cancel(sessionID)
            const startedAt = yield* SessionHistory.executionStartedAt(db, sessionID)
            yield* publishTerminal(bus, sessionID, outcome, {
              commit: settlement.commit,
              // The first idle marker needs its own start to separate older markerless history after reload.
              metadata: startedAt === undefined ? undefined : { executionStartedAt: startedAt },
            })
            // Post-commit delivery is best effort: a retained outbox marker is recovered on the
            // next restart, and a delivery defect must not fail the settled hook.
            yield* settlement.deliver.pipe(
              Effect.ignoreCause({ log: "Error", message: "Subagent report delivery failed" }),
            )
          }),
        ),
    })
    holder.coordinator = coordinator

    interruption = coordinator.interruption
    return Service.of({
      active: coordinator.active,
      isActive: coordinator.isActive,
      interrupt: (sessionID, options) =>
        Effect.gen(function* () {
          const interrupted = yield* coordinator.interrupt(sessionID, "user")
          if (interrupted) deferred.delete(sessionID)
          if (!options?.resume) return interrupted
          // Resume steering input and between-turn control work from the interrupted
          // intent. Queued next-turn prompts stay parked: a steer-scoped drain never
          // promotes them, and a control item behind a queued prompt waits its turn.
          // Interruption acknowledges before cleanup settles, so this wake usually lands
          // on the stopping execution's doorbell and starts the successor at settle.
          // Reading the inbox concurrently with the dying drain is safe: delivery consumes
          // rows inside uninterruptible publications, so a steer row is either still
          // promotable here or was fully delivered and needs no resumption.
          const next = yield* SessionInbox.nextPromotable(db, sessionID, "input")
          if (next === undefined) return interrupted
          if (next.delivery === "steer" || next.type === "compaction" || next.type === "move")
            yield* coordinator.wake(sessionID, "steer")
          return interrupted
        }),
      resume: (sessionID, options) =>
        options?.continuation
          ? SessionHistory.hasExecutionProgress(db, sessionID).pipe(
              Effect.flatMap((continuation) => coordinator.run(sessionID, { continuation })),
            )
          : coordinator.run(sessionID),
      wake: (sessionID, scope) =>
        Effect.gen(function* () {
          // Leave an orphaned claim to startup recovery even if new queue entries arrive first.
          if (scope === "queue" && !(yield* coordinator.isActive(sessionID)) && (yield* store.isClaimed(sessionID)))
            return
          yield* coordinator.wake(sessionID, scope)
        }),
      holdQueue,
      awaitIdle: coordinator.awaitIdle,
    })
  }),
)

/** Publishes the terminal event with the settlement's atomic commit. */
function publishTerminal(
  bus: Bus.Interface,
  sessionID: SessionSchema.ID,
  outcome: ReturnType<typeof terminal>,
  options: Bus.PublishOptions,
) {
  if (outcome.type === "succeeded") return bus.publish(SessionEvent.Execution.Succeeded, { sessionID }, options)
  if (outcome.type === "interrupted") {
    return bus.publish(SessionEvent.Execution.Interrupted, { sessionID, reason: outcome.reason }, options)
  }
  return bus.publish(SessionEvent.Execution.Failed, { sessionID, error: outcome.error }, options)
}

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [SessionStore.node, Instance.node, Bus.node, Database.node, Job.node, SessionInbox.node],
})

/** Low-level compatibility layer for callers that only need durable Session recording. */
export const noopLayer = Layer.succeed(
  Service,
  Service.of({
    active: Effect.succeed(new Set()),
    isActive: () => Effect.succeed(false),
    resume: () => Effect.void,
    wake: () => Effect.void,
    interrupt: () => Effect.succeed(false),
    awaitIdle: () => Effect.void,
  }),
)
