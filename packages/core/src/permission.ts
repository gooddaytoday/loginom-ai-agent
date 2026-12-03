export * as Permission from "./permission.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import type { ReplyNotice } from "@opencode/plugin/permission"
import { Context, Deferred, Effect, Layer, Schema } from "effect"
import { Permission } from "@opencode/schema/permission"
import { SessionEvent } from "@opencode/schema/session-event"
import type { Tool } from "@opencode/schema/tool"
import { Bus } from "./bus.js"
import { Location } from "./location.js"
import { Agent } from "./agent.js"
import { SessionErrors } from "./session/error.js"
import { SessionSchema } from "./session/schema.js"
import { SessionStore } from "./session/store.js"
import { Wildcard } from "./util/wildcard.js"
import { PermissionSaved } from "./permission/saved.js"
import { PluginHooks } from "./plugin/hooks.js"

const PermissionEffect = Permission.Effect
export { PermissionEffect as Effect }
export { Rule, Ruleset } from "@opencode/schema/permission"
const missingAgentPermissions: Permission.Ruleset = [{ action: "*", resource: "*", effect: "deny" }]

export const ID = Permission.ID
export type ID = typeof ID.Type

export const Source = Permission.Source
export type Source = typeof Source.Type

export const Request = Permission.Request
export type Request = typeof Request.Type

export const Reply = Permission.Reply
export type Reply = typeof Reply.Type

export interface AssertInput extends Omit<Request, "id" | "message"> {
  readonly id?: ID
  readonly agent?: Agent.ID
}

/** The requester fields of a permission request made by a tool call. */
export const invocation = (context: Pick<Tool.Context, "sessionID" | "agent" | "messageID" | "id">) => ({
  sessionID: context.sessionID,
  agent: context.agent,
  source: { type: "tool" as const, messageID: context.messageID, id: context.id },
})

export interface ReplyInput {
  readonly requestID: ID
  readonly reply: Reply
  readonly message?: string
  readonly notice?: string
}

const isReplyNotice = Schema.is(Schema.String.check(Schema.isMaxCodePoints(Permission.NoticeMaxLength)))

export interface AskResult {
  readonly id: ID
  readonly effect: Permission.Effect
}

export { Event } from "@opencode/schema/permission"

/**
 * Rules that settle a request which would otherwise ask, for work nobody is present to answer, such as a schedule's
 * check. A request they do not allow is denied. Configured denies still win, as they are evaluated first.
 */
export const Unattended = Context.Reference<Permission.Ruleset | undefined>("@opencode/Permission/Unattended", {
  defaultValue: () => undefined,
})

export class DeclinedError extends Schema.TaggedError<DeclinedError>()("Permission.DeclinedError", {}) {}

export class CorrectedError extends Schema.TaggedError<CorrectedError>()("Permission.CorrectedError", {
  feedback: Schema.String,
}) {
  override get message() {
    return this.feedback
  }
}

export class BlockedError extends Schema.TaggedError<BlockedError>()("Permission.BlockedError", {
  rules: Permission.Ruleset,
  permission: Schema.String,
  resources: Schema.Array(Schema.String),
  reason: Schema.String.pipe(Schema.optional),
}) {
  override get message() {
    return this.reason ?? `Permission denied: ${this.permission}`
  }
}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("Permission.NotFoundError", {
  requestID: ID,
}) {}

export class ReplyInProgressError extends Schema.TaggedError<ReplyInProgressError>()("Permission.ReplyInProgressError", {
  requestID: ID,
}) {}

export type Error = BlockedError | CorrectedError

function webOrigin(url: string) {
  return /^https?:\/\/[^/\\?#@\s*]+(?=[/\\?#]|$)/i.exec(url)?.[0]
}

/** Save the site's authority as written. An unusual URL can only be saved literally when it has no wildcards. */
export function site(url: string) {
  const origin = webOrigin(url)
  if (origin) return [origin, `${origin}/*`]
  return /[*?]/.test(url) ? [] : [url]
}

export function evaluate(action: string, resource: string, ...rulesets: Permission.Ruleset[]): Permission.Rule {
  const origin = action === "webfetch" ? webOrigin(resource) : undefined
  // A slashless query requests the same root path. Check both spellings against configured and saved rules.
  const withRootPath =
    origin !== undefined && resource[origin.length] === "?" ? `${origin}/${resource.slice(origin.length)}` : undefined

  return (
    rulesets
      .flat()
      .findLast(
        (rule) =>
          Wildcard.match(action, rule.action) &&
          (Wildcard.match(resource, rule.resource) ||
            (withRootPath !== undefined && Wildcard.match(withRootPath, rule.resource))),
      ) ?? {
      action,
      resource: "*",
      effect: "ask",
    }
  )
}

/** True when every resource for `action` is denied; trailing narrow denies preserve a blanket deny while any `allow` or `ask` keeps the action reachable. */
export function isActionDenied(action: string, ...rulesets: Permission.Ruleset[]): boolean {
  return rulesets
    .flat()
    .filter((rule) => Wildcard.match(action, rule.action))
    .reduce((denied, rule) => {
      if (rule.resource === "*") return rule.effect === "deny"
      return rule.effect === "deny" ? denied : false
    }, false)
}

export function merge(...rulesets: Permission.Ruleset[]): Permission.Ruleset {
  return rulesets.flat()
}

export interface Interface {
  readonly close: Effect.Effect<void>
  readonly ask: (input: AssertInput) => Effect.Effect<AskResult, SessionErrors.NotFoundError>
  readonly assert: (input: AssertInput) => Effect.Effect<void, Error | SessionErrors.NotFoundError>
  /** Fails only when the rules deny the request; never asks the user. */
  readonly assertNotDenied: (input: AssertInput) => Effect.Effect<void, BlockedError | SessionErrors.NotFoundError>
  /** True only when the rules already allow the request; never asks the user. */
  readonly allows: (input: AssertInput) => Effect.Effect<boolean, SessionErrors.NotFoundError>
  readonly reply: (input: ReplyInput, resolveNotice?: Effect.Effect<ReplyNotice>) => Effect.Effect<void, NotFoundError | ReplyInProgressError>
  readonly get: (id: ID) => Effect.Effect<Request | undefined>
  readonly forSession: (sessionID: SessionSchema.ID) => Effect.Effect<ReadonlyArray<Request>>
  readonly list: () => Effect.Effect<ReadonlyArray<Request>>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Permission") {}

interface Pending {
  readonly request: Request
  readonly agent?: Agent.ID
  readonly deferred: Deferred.Deferred<void, DeclinedError | CorrectedError>
  claimed: boolean
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const location = yield* Location.Service
    const agents = yield* Agent.Service
    const sessions = yield* SessionStore.Service
    const saved = yield* PermissionSaved.Service
    const hooks = yield* PluginHooks.Service
    const pending = new Map<ID, Pending>()
    let closed = false

    const close = Effect.gen(function* () {
      closed = true
      yield* Effect.forEach(Array.from(pending.values()), (item) =>
        bus
          .publish(Permission.Event.Replied, {
            sessionID: item.request.sessionID,
            requestID: item.request.id,
            reply: "reject",
          })
          .pipe(Effect.ensuring(Deferred.fail(item.deferred, new DeclinedError()))),
      )
      pending.clear()
    }).pipe(Effect.uninterruptible)
    yield* Effect.addFinalizer(() => close)

    const savedRules = Effect.fnUntraced(function* () {
      return (yield* saved.list({ projectID: location.project.id })).map(
        (item): Permission.Rule => ({
          action: item.action,
          resource: item.resource,
          effect: "allow",
        }),
      )
    })

    const configured = Effect.fnUntraced(function* (sessionID: SessionSchema.ID, agentID?: Agent.ID) {
      const session = yield* sessions.get(sessionID)
      if (!session) return yield* new SessionErrors.NotFoundError({ sessionID })
      const agent = yield* agents.resolve(agentID ?? session.agent)
      return merge(agent?.permissions ?? missingAgentPermissions, session.permissions ?? [])
    })

    function denied(input: Pick<Request, "action" | "resources">, rules: Permission.Ruleset) {
      return input.resources.some((resource) => evaluate(input.action, resource, rules).effect === "deny")
    }

    function relevant(input: AssertInput, rules: Permission.Ruleset) {
      return rules.filter((rule) => Wildcard.match(input.action, rule.action))
    }

    const evaluateInput = Effect.fnUntraced(function* (input: AssertInput) {
      const rules = yield* configured(input.sessionID, input.agent)
      if (denied(input, rules)) return { effect: "deny" as const, rules }
      // An explicitly empty save scope is a per-request decision. A wider project grant cannot answer it.
      const all = input.save?.length === 0 ? rules : [...rules, ...(yield* savedRules())]
      const effects = input.resources.map((resource) => evaluate(input.action, resource, all).effect)
      const effect: Permission.Effect = effects.includes("ask") ? "ask" : "allow"
      const event = yield* hooks.trigger("permission", "evaluate", {
        sessionID: input.sessionID,
        agent: input.agent,
        action: input.action,
        resources: input.resources,
        metadata: input.metadata,
        source: input.source,
        effect,
      })
      const unattended = yield* Unattended
      if (event.effect !== "ask" || unattended === undefined)
        return { effect: event.effect, message: event.message, rules: all }
      const settled = [...all, ...unattended]
      const allowed = input.resources.every((resource) => evaluate(input.action, resource, settled).effect === "allow")
      if (allowed) return { effect: "allow" as const, rules: all }
      return {
        effect: "deny" as const,
        message: `Permission ${input.action} needs approval, and nobody is present to give it`,
        rules: all,
      }
    })

    function request(input: AssertInput, message?: string): Request {
      return {
        id: input.id ?? ID.create(),
        sessionID: input.sessionID,
        action: input.action,
        resources: input.resources,
        save: input.save,
        // Tools copy optional inputs straight into metadata; undefined values are not JSON and would
        // fail the HttpApi response encoder when clients list pending requests.
        metadata:
          input.metadata &&
          Object.fromEntries(Object.entries(input.metadata).filter(([, value]) => value !== undefined)),
        source: input.source,
        message,
      }
    }

    const create = (request: Request, agent?: Agent.ID) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const deferred = yield* Deferred.make<void, DeclinedError | CorrectedError>()
          const item: Pending = { request, agent, deferred, claimed: false }
          if (closed) {
            yield* Deferred.fail(deferred, new DeclinedError())
            return item
          }
          if (pending.has(request.id))
            return yield* Effect.die(new Error(`Duplicate pending permission ID: ${request.id}`))
          pending.set(request.id, item)
          yield* bus
            .publish(Permission.Event.Asked, request)
            .pipe(Effect.onError(() => Effect.sync(() => pending.delete(request.id))))
          return item
        }),
      )

    const ask = Effect.fn("Permission.ask")(function* (input: AssertInput) {
      if (closed) return { id: input.id ?? ID.create(), effect: "deny" as const }
      const result = yield* evaluateInput(input)
      const value = request(input, result.message)
      if (result.effect === "ask") yield* create(value, input.agent)
      return { id: value.id, effect: result.effect }
    })

    const assert = Effect.fn("Permission.assert")((input: AssertInput) =>
      Effect.gen(function* () {
        if (closed) return yield* Effect.die(new DeclinedError())
        const result = yield* evaluateInput(input)
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (result.effect === "deny") {
              return yield* new BlockedError({
                rules: relevant(input, result.rules),
                permission: input.action,
                resources: input.resources,
                reason: result.message,
              })
            }
            if (result.effect === "allow") return
            const item = yield* create(request(input, result.message), input.agent)
            return yield* restore(Deferred.await(item.deferred)).pipe(
              // Deliberate defect tunnel: leaves wrap execution in blanket `mapError`, which
              // must not convert a user's decline into model-facing tool output. The decline
              // resurfaces as a typed failure at SessionModelRequest.executeTool. A decline
              // WITH feedback (CorrectedError) intentionally stays typed so the leaf can turn
              // it into ToolFailure and the model continues.
              Effect.catchTag("Permission.DeclinedError", (error) => Effect.die(error)),
              Effect.ensuring(
                Effect.sync(() => {
                  if (pending.get(item.request.id) === item) pending.delete(item.request.id)
                }),
              ),
            )
          }),
        )
      }),
    )

    const assertNotDenied = Effect.fn("Permission.assertNotDenied")(function* (input: AssertInput) {
      const result = yield* evaluateInput(input)
      if (result.effect !== "deny") return
      return yield* new BlockedError({
        rules: relevant(input, result.rules),
        permission: input.action,
        resources: input.resources,
        reason: result.message,
      })
    })

    const allows = Effect.fn("Permission.allows")(function* (input: AssertInput) {
      if (closed) return false
      return (yield* evaluateInput(input)).effect === "allow"
    })

    const prepareReplyNotice = (request: Request, notice: Effect.Effect<ReplyNotice>) =>
      Effect.gen(function* () {
        const resolved = yield* notice
        const description = typeof resolved === "string" ? resolved : resolved?.notice
        const persisted = typeof resolved === "object" && resolved?.persisted === true
        if (description === undefined || isReplyNotice(description)) return { description, persisted }
        yield* Effect.logWarning(`Permission reply notice exceeds ${Permission.NoticeMaxLength} Unicode code points`, {
          requestID: request.id,
        })
        return { persisted }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not prepare permission reply notice", { requestID: request.id, cause }).pipe(
            Effect.as(undefined),
          ),
        ),
      )

    const publishReplyNotice = (request: Request, description?: string) => {
      if (!description) return Effect.void
      return Effect.gen(function* () {
        let sessionID: SessionSchema.ID | undefined = request.sessionID
        while (sessionID) {
          const session: SessionSchema.Info | undefined = yield* sessions.get(sessionID)
          if (!session) break
          yield* bus.publish(SessionEvent.PermissionReplied, {
            sessionID,
            requestID: request.id,
            description,
          })
          sessionID = session.parentID
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not record permission reply", {
            sessionID: request.sessionID,
            requestID: request.id,
            cause,
          }),
        ),
      )
    }

    const settle = (item: Pending, reply: Reply, message?: string) =>
      Effect.gen(function* () {
        pending.delete(item.request.id)
        if (reply === "reject")
          yield* Deferred.fail(item.deferred, message ? new CorrectedError({ feedback: message }) : new DeclinedError())
        else yield* Deferred.succeed(item.deferred, undefined)
        yield* bus.publish(Permission.Event.Replied, {
          sessionID: item.request.sessionID,
          requestID: item.request.id,
          reply,
        })
      })

    const reply = Effect.fn("Permission.reply")((input: ReplyInput, resolveNotice?: Effect.Effect<ReplyNotice>) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const existing = pending.get(input.requestID)
          if (!existing || closed) return yield* new NotFoundError({ requestID: input.requestID })
          if (existing.claimed) return yield* new ReplyInProgressError({ requestID: input.requestID })
          existing.claimed = true

          const resources = input.reply === "always" ? existing.request.save : undefined
          if (resources?.length) {
            // Keep the prompt available for a retry if writing the approval fails.
            yield* saved.add({ projectID: location.project.id, action: existing.request.action, resources }).pipe(
              Effect.onError(() =>
                Effect.sync(() => {
                  existing.claimed = false
                }),
              ),
            )
          }
          const notice = yield* prepareReplyNotice(existing.request, resolveNotice ?? Effect.succeed(input.notice))
          if (closed || pending.get(input.requestID) !== existing) {
            if (resources?.length || notice?.persisted) return
            return yield* new NotFoundError({ requestID: input.requestID })
          }
          yield* settle(existing, input.reply, input.message)

          if (input.reply === "reject") {
            for (const item of pending.values()) {
              if (item.request.sessionID !== existing.request.sessionID || item.claimed) continue
              // Feedback applies to the whole batch, so parallel asks don't end the step.
              yield* settle(item, "reject", input.message)
            }
          } else if (resources?.length) {
            for (const [id, item] of pending) {
              if (item.claimed) continue
              const result = yield* evaluateInput({ ...item.request, agent: item.agent }).pipe(
                Effect.catchTag("Session.NotFoundError", () => Effect.undefined),
              )
              if (result?.effect !== "allow" || item.claimed || pending.get(id) !== item) continue
              yield* settle(item, "always")
            }
          }
          yield* publishReplyNotice(existing.request, notice?.description)
        }),
      ),
    )

    const list = Effect.fn("Permission.list")(function* () {
      return Array.from(pending.values(), (item) => item.request)
    })

    const get = Effect.fn("Permission.get")(function* (id: ID) {
      return pending.get(id)?.request
    })

    const forSession = Effect.fn("Permission.forSession")(function* (sessionID: SessionSchema.ID) {
      return Array.from(pending.values(), (item) => item.request).filter((request) => request.sessionID === sessionID)
    })

    return Service.of({ ask, assert, assertNotDenied, allows, reply, get, forSession, list, close })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Bus.node, Location.node, Agent.node, SessionStore.node, PermissionSaved.node, PluginHooks.node],
})
