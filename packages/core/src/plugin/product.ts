export * as PluginProduct from "./product.js"

// Fork seam U1 (catalog CAT-07): the Loginom AI Agent product plugin is built in, runs last in `post`, and its ID is
// guarded against config removals and reserved against packages that claim it.
import createLoginomAgent, {
  checkNodeDraftDelivery,
  Dashboard,
  instructionsKey,
  isModelServerID,
  modelServerFetch,
  modelServerHandlers,
  pluginID,
  ModelServerRpc,
  ownSkillsProfile,
  profileInstructions,
  providerPrefix,
  registerPackageReferencesRpc,
  registerWindowRpc,
  removeExportReceipts,
  usesSessionRpcLocation as productUsesSessionRpcLocation,
} from "@loginom-ai-agent/loginom-agent"
import { ServiceHost } from "@loginom-ai-agent/loginom-agent/host"
import { Integration } from "@opencode/schema/integration"
import type { ConfigPolicy } from "@opencode/schema/config/policy"
import type { SessionMessage } from "@opencode/schema/session-message"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { Wildcard } from "@opencode/util/wildcard"
import { Context, Effect, Layer, Option, Schema, Scope, Stream } from "effect"
import { Config } from "../config.js"
import { ConfigEntryObserver } from "../config/plugin/entry-observer.js"
import { ConfigManaged } from "../config/managed.js"
import { Credential } from "../credential.js"
import { Formatter } from "../formatter.js"
import type { KV } from "../kv.js"
import { ManagedPolicy } from "../managed-policy.js"
import { ModelResolver } from "../model-resolver.js"
import { ModelsDev } from "../models-dev.js"
import { Provider } from "../provider.js"
import { InstructionEntry } from "../session/instruction-entry.js"
import { Session } from "../session.js"
import { Skill } from "../skill.js"
import type { InternalPlugin } from "./internal.js"
import { PluginPromise } from "./promise.js"
import type { Rpc } from "../rpc.js"
import { storageNamespace } from "./storage.js"

export function usesSessionRpcLocation(rpcID: string, method: string): boolean {
  return productUsesSessionRpcLocation(rpcID, method)
}

export const removeSessionExportReceipts = (sessionID: Session.ID) => Effect.sync(() => removeExportReceipts(sessionID))

const decodeSessionID = Schema.decodeUnknownEffect(Session.ID)

const connectAction = "integration.connect"

function modelServerConnectAllowed(policies: readonly ConfigPolicy.Info[], id?: string) {
  const allowed = (id: string) => ManagedPolicy.decision(policies, connectAction, id) !== "deny"
  if (id !== undefined) return allowed(id)

  // A rule matching the non-hex suffix by wildcards covers every possible address hash.
  const anyServer = providerPrefix + "!".repeat(64)
  const blanket = policies.findLastIndex(
    ({ action, resource }) => action === connectAction && !resource.includes("!") && Wildcard.match(anyServer, resource),
  )
  if (policies[blanket]?.effect !== "deny") return true

  // With no address yet, keep setup available if a subsequent allow can apply to this namespace.
  return policies.slice(blanket + 1).some(({ action, effect, resource }) => {
    if (action !== connectAction || effect !== "allow") return false
    const pattern = Wildcard.caseInsensitive() ? resource.toLowerCase() : resource
    const literal = pattern.split(/[*?]/u, 1)[0] ?? ""
    if (literal === pattern) return isModelServerID(literal) && allowed(literal)
    return providerPrefix.startsWith(literal) || literal.startsWith(providerPrefix)
  })
}

ModelResolver.registerTransportFetch((model) => {
  if (
    isModelServerID(model.providerID) &&
    Provider.packageName(model.package) === "@opencode/ai/providers/openai-compatible"
  )
    return modelServerFetch
})

export const checkPromptDelivery = (rpc: Rpc.Interface, sessionID: string, metadata: unknown) =>
  checkNodeDraftDelivery(sessionID, metadata, () =>
    rpc.call("loginom.package-state", "snapshot", { sessionID }).pipe(
      Effect.timeoutOption("8 seconds"),
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    ),
  )
const profileEntry = InstructionEntry.Key.make("loginom-profile")

export const initialInstructions = Effect.fn("PluginProduct.initialInstructions")(function* (
  kv: KV.Interface,
  parent?: InstructionEntry.Snapshot,
): Effect.fn.Return<InstructionEntry.Snapshot | undefined> {
  if (parent) {
    const entry = parent.find((item) => item.key === profileEntry && !item.removed)
    return entry ? [entry] : undefined
  }
  const text = profileInstructions(yield* kv.get(storageNamespace(pluginID) + instructionsKey))
  if (text) return [{ key: profileEntry, value: text, removed: false }]
})

// No formatter runs in a dashboard's work folder, whatever the config says (B2.9d, guarantee G1): a formatter loads
// its own config from the folder of the file it formats (Prettier runs `src/.prettierrc.cjs`), and there the model
// writes. The Promise API has no formatter domain, so the product plugin's activation, the last, removes them all.
export const plugins: readonly InternalPlugin[] = [
  {
    id: pluginID,
    effect: (ctx) =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const formatter = yield* Formatter.Service
        const policy = yield* Policy
        const dashboard = Dashboard.latch(ctx.location.directory)
        yield* formatter.transform((editor) => {
          if (dashboard()) editor.list().forEach((name) => editor.remove(name))
        })
        yield* registerWindowRpc(ctx).pipe(Effect.orDie)
        yield* registerPackageReferencesRpc(ctx).pipe(Effect.orDie)
        // The public session representation omits workspaceID.
        const readSession = (id: string) =>
          Effect.runPromise(
            decodeSessionID(id).pipe(
              Effect.flatMap(sessions.get),
              Effect.orElseSucceed(() => undefined),
            ),
          )
        const config = yield* Config.Service
        const skills = yield* Skill.Service
        const run = Effect.runPromiseWith(yield* Effect.context<Scope.Scope>())
        const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, ctx.skill.reload())
        const skillPolicy = (id: string, managedOnly: boolean) => {
          const entries = managedOnly
            ? loaded.entries.filter((entry) => entry instanceof ConfigManaged.Document)
            : loaded.entries
          return ManagedPolicy.match(ManagedPolicy.statements(entries), "skill.use", id)?.effect
        }
        async function* copiedAssistants(sessionID: Session.ID) {
          const limit = 64
          let after: SessionMessage.ID | undefined
          while (true) {
            const messages = await Effect.runPromise(sessions.messagesWithRefs({
              sessionID,
              type: "assistant",
              order: "asc",
              limit,
              cursor: after ? { id: after, direction: "next" } : undefined,
            }))
            yield messages
            after = messages.at(-1)?.id
            if (messages.length < limit || !after) return
          }
        }
        const product = createLoginomAgent(readSession, {
          terminalDisabled: policy.terminalDisabled,
          readMessage: (input) => Effect.runPromise(sessions.message(input)),
          bindOwnSkills: policy.ownSkills,
          registerSkills: (apply) => run(skills.transform(apply)).then(() => undefined),
          skillPolicy,
        }, copiedAssistants)
        yield* PluginPromise.fromPromise(product).effect(ctx)
        const credential = yield* Credential.Service
        const models = yield* ModelsDev.Service
        const allowed = (id?: string) =>
          config
            .entries()
            .pipe(Effect.map((entries) => modelServerConnectAllowed(ManagedPolicy.statements(entries), id)))
        const mutate = <A, E>(edit: (profile: Config.ProfileEditor) => Effect.Effect<A, E>) =>
          config.withProfileUpdate
            ? config.withProfileUpdate((profile) => Effect.uninterruptible(edit(profile)))
            : Effect.fail("Config updates are unavailable")
        const modelServer = yield* ctx.rpc
          .register(
            ModelServerRpc,
            modelServerHandlers({
              catalogAvailable: models.remoteAvailable ?? Effect.succeed(false),
              allowed,
              save: (id, provider, key) =>
                mutate((editor) =>
                  Effect.gen(function* () {
                    const profile = yield* editor.read()
                    const providerID =
                      Object.entries(profile?.providers ?? {}).find(
                        ([existing, value]) =>
                          isModelServerID(existing) && value.settings?.baseURL === provider.settings?.baseURL,
                      )?.[0] ?? id
                    if (!(yield* allowed(providerID))) return
                    const integrationID = Integration.ID.make(providerID)
                    const previous = yield* credential.list(integrationID)
                    const active = key ? previous.find((entry) => entry.value.type === "key") : undefined
                    const value = key ? Credential.Key.make({ type: "key", key }) : undefined
                    const stored =
                      value && !active
                        ? yield* credential.create({
                            integrationID,
                            value,
                          })
                        : undefined
                    yield* editor
                      .update({ providers: { [providerID]: provider } })
                      .pipe(Effect.onError(() => (stored ? credential.remove(stored.id) : Effect.void)))
                    if (active && value) {
                      yield* credential.update(active.id, { value })
                      yield* credential.activate(active.id)
                    }
                    yield* Effect.forEach(
                      previous.filter((entry) => entry.id !== active?.id),
                      (entry) => credential.remove(entry.id),
                    )
                    return providerID
                  }),
                ),
              remove: (id) =>
                mutate((editor) =>
                  Effect.gen(function* () {
                    const profile = yield* editor.read()
                    const stored = yield* credential.list(Integration.ID.make(id))
                    yield* Effect.forEach(stored, (entry) => credential.remove(entry.id))
                    if (!profile?.providers?.[id]) return
                    return yield* editor.update({ providers: { [id]: undefined } }).pipe(
                      Effect.as(undefined),
                      Effect.catch((error) =>
                        stored.length
                          ? Effect.succeed("modelServerRemoveProfileFailed" as const)
                          : Effect.fail(error),
                      ),
                    )
                  }),
                ),
            }),
          )
          .pipe(Effect.orDie)
        if (models.remoteAvailabilityChanges)
          yield* models.remoteAvailabilityChanges.pipe(
            Stream.runForEach((available) =>
              modelServer.events.emit("catalogAvailabilityChanged", { available }).pipe(Effect.ignore),
            ),
            Effect.forkScoped({ startImmediately: true }),
          )
      }),
  },
]
export const ids: readonly string[] = plugins.map((plugin) => plugin.id)

// One snapshot for all Locations. The product CLI supplies its startup network mode through the process's Host.
// An embedded server without that Host reads its profile when this global layer starts.
export class Policy extends Context.Service<
  Policy,
  { readonly packagesAllowed: boolean; readonly terminalDisabled: boolean; readonly ownSkills: ReturnType<typeof ownSkillsProfile> }
>()("@opencode/PluginProduct/Policy") {}

export function configured(allowed = true) {
  return makeGlobalNode({
    service: Policy,
    layer: Layer.effect(
      Policy,
      Effect.gen(function* () {
        const global = yield* Global.Service
        const network = yield* Effect.promise(() => ServiceHost.networkMode(global.config))
        return Policy.of({ packagesAllowed: allowed, terminalDisabled: network === "device", ownSkills: ownSkillsProfile() })
      }),
    ),
    deps: [Global.node],
  })
}

export const node = configured()
