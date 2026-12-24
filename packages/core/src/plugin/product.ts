export * as PluginProduct from "./product.js"

// Fork seam U1 (catalog CAT-07): the Loginom AI Agent product plugin is built in, runs last in `post`, and its ID is
// guarded against config removals and reserved against packages that claim it.
import createLoginomAgent, {
  checkNodeDraftDelivery,
  Dashboard,
  instructionsKey,
  isModelServerID,
  modelServerIDFamily,
  modelServerFetch,
  modelServerHandlers,
  networkConnections,
  NetworkConnectionsRpc,
  pluginID,
  ModelServerRpc,
  ownSkillsProfile,
  profileInstructions,
  registerPackageReferencesRpc,
  registerWindowRpc,
  removeExportReceipts,
  requiresSessionRpcLocation,
  usesSessionRpcLocation as productUsesSessionRpcLocation,
} from "@loginom-ai-agent/loginom-agent"
import { ServiceHost } from "@loginom-ai-agent/loginom-agent/host"
import { modelServerID } from "@loginom-ai-agent/loginom-agent/model-server-provider"
import { Integration } from "@opencode/schema/integration"
import type { ConfigPolicy } from "@opencode/schema/config/policy"
import type { SessionMessage } from "@opencode/schema/session-message"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { NetworkGate } from "@opencode/util/network-gate"
import { Context, Effect, Layer, Option, Schema, Scope, Stream } from "effect"
import { Config } from "../config.js"
import { ConfigEntryObserver } from "../config/plugin/entry-observer.js"
import { Credential } from "../credential.js"
import { Formatter } from "../formatter.js"
import { Instructions } from "../instructions/index.js"
import { Integration as Integrations } from "../integration.js"
import type { KV } from "../kv.js"
import { ManagedPolicy } from "../managed-policy.js"
import { Model } from "../model.js"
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

export { requiresSessionRpcLocation }

export function usesSessionRpcLocation(rpcID: string, method: string): boolean {
  return productUsesSessionRpcLocation(rpcID, method)
}

export const removeSessionExportReceipts = (sessionID: Session.ID) => Effect.sync(() => removeExportReceipts(sessionID))

const decodeSessionID = Schema.decodeUnknownEffect(Session.ID)

const connectAction = "integration.connect"

function modelServerConnectAllowed(policies: readonly ConfigPolicy.Info[], id?: string) {
  return id === undefined
    ? ManagedPolicy.allowsSome(policies, connectAction, modelServerIDFamily)
    : ManagedPolicy.decision(policies, connectAction, id) === "allow"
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
const profileSource = Instructions.Key.make(`api/${profileEntry}`)

export const currentInstructions = Effect.fn("PluginProduct.currentInstructions")(function* (
  kv: KV.Interface,
  entries: Instructions.List,
): Effect.fn.Return<Instructions.List> {
  const text = profileInstructions(yield* kv.get(storageNamespace(pluginID) + instructionsKey))
  // Earlier versions stored this key on each conversation, including in its instruction baseline.
  const sources = entries.filter((entry) => entry.key !== profileSource)
  if (text) sources.push({ live: true, key: profileSource, text: InstructionEntry.renderBlock(profileEntry, text) })
  return sources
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
        const skillPolicy = (id: string) => {
          const statements = ManagedPolicy.statements(loaded.entries)
          if (ManagedPolicy.decision(statements, "skill.use", id) === "allow") return undefined
          // A general denial does not lift the denial of one skill it follows.
          const narrower = statements.filter((statement) => statement.resource !== "*" || statement.effect !== "deny")
          return ManagedPolicy.decision(narrower, "skill.use", id) === "deny" ? "name" : "all"
        }
        async function* storedAssistants(sessionID: Session.ID, before?: SessionMessage.ID) {
          const limit = 64
          const direction = before ? "previous" : "next"
          let anchor = before
          while (true) {
            const messages = await Effect.runPromise(sessions.messagesWithRefs({
              sessionID,
              type: "assistant",
              order: "asc",
              limit,
              cursor: anchor ? { id: anchor, direction } : undefined,
            }))
            yield messages
            anchor = (before ? messages[0] : messages.at(-1))?.id
            if (messages.length < limit || !anchor) return
          }
        }
        const product = createLoginomAgent(readSession, {
          networkClosed: policy.networkClosed,
          readMessage: (input) => Effect.runPromise(sessions.message(input)),
          bindOwnSkills: policy.ownSkills,
          registerSkills: (apply) => run(skills.transform(apply)).then(() => undefined),
          skillPolicy,
        }, storedAssistants)
        yield* PluginPromise.fromPromise(product).effect(ctx)
        const credential = yield* Credential.Service
        const models = yield* ModelsDev.Service
        const administrator = (id: string) =>
          NetworkGate.modelServers().some((server) => modelServerID(server.address) === id)
        const allowed = (id?: string) =>
          config
            .entries()
            .pipe(
              Effect.map((entries) => {
                if (id !== undefined && administrator(id)) return true
                // The administrator chose the models, so nothing offers to connect another server.
                if (id === undefined && NetworkGate.modelServers().length) return false
                return modelServerConnectAllowed(ManagedPolicy.statements(entries), id)
              }),
            )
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
              save: (id, provider, key, replaces) =>
                mutate((editor) =>
                  Effect.gen(function* () {
                    const profile = yield* editor.read()
                    const providerID =
                      Object.entries(profile?.providers ?? {}).find(
                        ([existing, value]) =>
                          isModelServerID(existing) && value.settings?.baseURL === provider.settings?.baseURL,
                      )?.[0] ?? id
                    if (!(yield* allowed(providerID)) || (replaces && administrator(replaces))) return
                    const integrationID = Integration.ID.make(providerID)
                    const previous = yield* credential.list(integrationID)
                    const replaced = replaces ? yield* credential.list(Integration.ID.make(replaces)) : []
                    const value = key
                      ? Credential.Key.make({ type: "key", key })
                      : replaced.find((entry) => entry.value.type === "key")?.value
                    const active = value ? previous.find((entry) => entry.value.type === "key") : undefined
                    const stored =
                      value && !active
                        ? yield* credential.create({
                            integrationID,
                            value,
                          })
                        : undefined
                    const moved = replaces !== undefined && replaces !== providerID
                    // One edit, so a failure leaves the old server with its key.
                    yield* editor
                      .update({
                        providers: {
                          // The administrator's file holds the rest; the employee adds only a key.
                          ...(administrator(providerID) ? {} : { [providerID]: provider }),
                          ...(moved ? { [replaces]: undefined } : {}),
                        },
                      })
                      .pipe(Effect.onError(() => (stored ? credential.remove(stored.id) : Effect.void)))
                    if (active && value) {
                      yield* credential.update(active.id, { value })
                      yield* credential.activate(active.id)
                    }
                    yield* Effect.forEach(
                      previous.filter((entry) => entry.id !== active?.id),
                      (entry) => credential.remove(entry.id),
                    )
                    if (moved) yield* Effect.forEach(replaced, (entry) => credential.remove(entry.id))
                    return providerID
                  }),
                ),
              remove: (id) =>
                administrator(id) ? Effect.succeed("modelServerDenied" as const) : mutate((editor) =>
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
        const network = ServiceHost.network()
        const profile = ServiceHost.networkProfile()
        if (network && profile) {
          const providers = yield* Provider.Service
          const chats = yield* Model.Service
          const integrations = yield* Integrations.Service
          // What the pages «Провайдеры» and «Модели» show. OpenCode's free catalog has no connection, so it counts while
          // it offers a model.
          const connected = Effect.fnUntraced(function* () {
            const [available, offered, connections, catalog, denied] = yield* Effect.all([
              providers.available(),
              chats.available(),
              integrations.list(),
              models.get(),
              providers.modelUseDenied(),
            ])
            const known = new Set<string>(catalog.map(({ info }) => info.id))
            // A sign-in can move a cloud to another address of its own; only the settings make it somebody's server.
            const placed = new Set(
              loaded.entries.flatMap((entry) =>
                entry.type === "document"
                  ? Object.entries(entry.info.providers ?? {}).flatMap(([id, item]) => (item.settings?.baseURL ? id : []))
                  : [],
              ),
            )
            const saved = new Set<string>(connections.flatMap((entry) => (entry.connections.length ? entry.id : [])))
            const active = available
              .filter(({ id }) => id !== "opencode" || offered.some((model) => model.providerID === id))
              .map((provider) => ({
                id: provider.id,
                name: provider.name,
                package: provider.package,
                settings: provider.settings,
                cloud: known.has(provider.id) && !placed.has(provider.id),
                key: saved.has(provider.integrationID ?? provider.id),
              }))
            if (!NetworkGate.closed()) return active
            // The contour takes a provider away, and only its saved connection remains.
            const cut = connections.flatMap(({ id, name, connections }) =>
              (known.has(id) || isModelServerID(id)) &&
              denied(id) &&
              connections.some((connection) => connection.type === "credential")
                ? { id, name, cloud: true, key: true }
                : [],
            )
            return [...active, ...cut]
          })
          yield* ctx.rpc
            .register(NetworkConnectionsRpc, {
              status: () =>
                connected().pipe(
                  Effect.flatMap((providers) => Effect.promise(() => networkConnections(network, profile, providers))),
                ),
            })
            .pipe(Effect.orDie)
        }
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

// One network snapshot for all Locations. The product CLI supplies it through the process's Host. An embedded server
// without that Host watches its own profile.
export class Policy extends Context.Service<
  Policy,
  { readonly packagesAllowed: boolean; readonly networkClosed: () => boolean; readonly ownSkills: ReturnType<typeof ownSkillsProfile> }
>()("@opencode/PluginProduct/Policy") {}

export function configured(allowed = true) {
  return makeGlobalNode({
    service: Policy,
    layer: Layer.effect(
      Policy,
      Effect.gen(function* () {
        const global = yield* Global.Service
        const network =
          ServiceHost.network() ??
          (yield* Effect.acquireRelease(
            Effect.sync(() => ServiceHost.watchNetwork(global.config)),
            (own) => Effect.sync(() => own[Symbol.dispose]()),
          ))
        yield* Effect.promise(network.snapshot)
        return Policy.of({
          packagesAllowed: allowed,
          networkClosed: () => network.current()?.mode !== "online",
          ownSkills: ownSkillsProfile(),
        })
      }),
    ),
    deps: [Global.node],
  })
}

export const node = configured()
