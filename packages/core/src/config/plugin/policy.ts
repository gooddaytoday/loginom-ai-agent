export * as ConfigPolicyPlugin from "./policy.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect, Stream } from "effect"
import { isDeepStrictEqual } from "node:util"
import { Bus } from "../../bus.js"
import { Config } from "../../config.js"
import { Credential } from "../../credential.js"
import { ManagedPolicy } from "../../managed-policy.js"
import { State } from "../../state.js"
import { Wildcard } from "../../util/wildcard.js"
import { WebSearch } from "../../websearch.js"
import { ConfigIntegration } from "../integration.js"
import { ConfigEntryObserver } from "./entry-observer.js"

export const Plugin = define({
  id: "opencode.config.policy",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const credentials = yield* Credential.Service
    const websearch = yield* WebSearch.Service
    const bus = yield* Bus.Service
    const readModelPolicies = config
      .entries()
      .pipe(
        Effect.map((entries) =>
          ManagedPolicy.statements(entries).filter(
            (policy) => policy.action === "provider.use" || policy.action === "integration.use",
          ),
        ),
      )
    let modelPolicies = yield* readModelPolicies
    const reloadIntegrations = Effect.gen(function* () {
      const next = yield* readModelPolicies
      if (isDeepStrictEqual(modelPolicies, next)) return

      modelPolicies = next
      yield* ctx.integration.reload()
    })
    const reload = State.batch(
      Effect.all(
        [reloadIntegrations, ctx.provider.reload(), ctx.mcp.reload(), ctx.skill.reload(), websearch.reload()],
        { discard: true },
      ),
    )
    const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, reload)
    // Documents reverse so earlier-loaded policy wins: managed policy, then a Console config document, then user
    // and project files.
    const policies = () => ManagedPolicy.statements(loaded.entries)
    // `integration.use` names the account behind each integration's active connection. Reading stored metadata
    // never refreshes a credential.
    const current = { accounts: ManagedPolicy.accounts(yield* credentials.all()) }
    yield* bus.subscribe([Credential.Event.Updated, Credential.Event.Switched]).pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          const next = ManagedPolicy.accounts(yield* credentials.all())
          if (
            next.size === current.accounts.size &&
            Array.from(next).every(([id, account]) => current.accounts.get(id) === account)
          )
            return
          current.accounts = next
          yield* State.batch(
            Effect.all(
              [
                modelPolicies.some((policy) => policy.action === "integration.use")
                  ? ctx.integration.reload()
                  : Effect.void,
                ctx.provider.reload(),
                websearch.reload(),
              ],
              { discard: true },
            ),
          )
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
    const integrationDenied = (statements: ReturnType<typeof policies>, integrationID: string) =>
      ManagedPolicy.decision(
        statements,
        "integration.use",
        ManagedPolicy.integrationResource(integrationID, current.accounts.get(integrationID)),
      ) === "deny"
    const providerDenied = (statements: ReturnType<typeof policies>, providerID: string, integrationID: string) =>
      ManagedPolicy.decision(statements, "provider.use", providerID) === "deny" ||
      integrationDenied(statements, integrationID)

    yield* ctx.integration.transform((editor) => {
      const statements = policies()
      for (const integration of editor.list()) {
        if (integration.metadata?.source === "mcp") continue
        if (!providerDenied(statements, integration.id, integration.id)) continue
        integration.metadata = { ...integration.metadata, modelUseDenied: true }
      }
    })
    const runSync = Effect.runSyncWith(yield* Effect.context())
    yield* ctx.provider.transform((providers) => {
      const statements = policies()
      // A provider a well-known origin defines belongs to that origin; others to their own integration.
      const suppliers = ConfigIntegration.suppliers(loaded.entries)
      const denied: string[] = []
      for (const record of providers.list()) {
        if (
          !providerDenied(
            statements,
            record.provider.id,
            suppliers.get(record.provider.id) ?? record.provider.integrationID ?? record.provider.id,
          )
        )
          continue
        providers.remove(record.provider.id)
        // Skip unconfigured catalog entries; deny-all policies would otherwise log the whole catalog.
        if (record.provider.activation === "enabled") denied.push(record.provider.id)
      }
      if (denied.length) runSync(Effect.logDebug("providers denied by policy", { providers: denied }))
    })
    // Every built-in web search provider shares its integration's ID.
    yield* websearch.transform((editor) => {
      const statements = policies()
      for (const provider of editor.list()) {
        if (
          ManagedPolicy.decision(statements, "websearch.use", provider.id) === "deny" ||
          integrationDenied(statements, provider.id)
        )
          editor.remove(provider.id)
      }
    })
    yield* ctx.mcp.transform((servers) => {
      const statements = policies()
      for (const [name] of servers.list()) {
        if (ManagedPolicy.decision(statements, "mcp.use", name) === "deny") servers.remove(name)
      }
    })
    yield* ctx.skill.transform((skills) => {
      const statements = policies()
      for (const skill of skills.list()) {
        if (ManagedPolicy.decision(statements, "skill.use", skill.id) === "deny") skills.remove(skill.id)
      }
    })
    yield* ctx.permission.hook("evaluate", (event) =>
      Effect.sync(() => {
        const statements = policies()
        const denied = event.resources
          .map((resource) =>
            statements.findLast(
              (policy) =>
                policy.action === "tool.use" && Wildcard.match(`${event.action}:${resource}`, policy.resource),
            ),
          )
          .find((policy) => policy?.effect === "deny")
        if (!denied) return
        event.effect = "deny"
        event.message = denied.message
      }),
    )
  }),
})
