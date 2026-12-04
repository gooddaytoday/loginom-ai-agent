export * as PluginProduct from "./product.js"

// Fork seam U1 (catalog CAT-07): the Loginom AI Agent product plugin is built in, runs last in `post`, and its ID is
// guarded against config removals and reserved against packages that claim it.
import createLoginomAgent, {
  checkNodeDraftDelivery,
  Dashboard,
  instructionsKey,
  hubSkillsProfile,
  isModelServerID,
  modelServerIDFamily,
  modelServerFetch,
  modelServerHandlers,
  pluginID,
  ModelServerRpc,
  ServiceHost,
  ownSkillsProfile,
  profileInstructions,
  registerPackageReferencesRpc,
  registerWindowRpc,
  removeExportReceipts,
  requiresSessionRpcLocation,
  usesSessionRpcLocation as productUsesSessionRpcLocation,
} from "@loginom-ai-agent/loginom-agent"
import { permissionKinds, permissionTable } from "@loginom-ai-agent/product/permissions"
import { Integration } from "@opencode/schema/integration"
import type { ConfigPolicy } from "@opencode/schema/config/policy"
import type { SessionMessage } from "@opencode/schema/session-message"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer, Option, Schema, Scope, Stream } from "effect"
import { Config } from "../config.js"
import { ConfigEntryObserver } from "../config/plugin/entry-observer.js"
import { ConfigManaged } from "../config/managed.js"
import { Credential } from "../credential.js"
import { Flag } from "../flag.js"
import { Formatter } from "../formatter.js"
import { Instructions } from "../instructions/index.js"
import type { KV } from "../kv.js"
import { ManagedPolicy } from "../managed-policy.js"
import { ModelResolver } from "../model-resolver.js"
import { ModelsDev } from "../models-dev.js"
import { Provider } from "../provider.js"
import { InstructionEntry } from "../session/instruction-entry.js"
import { Session } from "../session.js"
import { TerminalPolicy } from "../terminal-policy.js"
import { Skill } from "../skill.js"
import type { InternalPlugin } from "./internal.js"
import { PluginPromise } from "./promise.js"
import type { Rpc } from "../rpc.js"
import { storageNamespace } from "./storage.js"
import { Wildcard } from "@opencode/util/wildcard"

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
        const terminal = yield* TerminalPolicy.Service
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
        const managedStatements = () =>
          ManagedPolicy.statements(loaded.entries.filter((entry) => entry instanceof ConfigManaged.Document))
        const managedPermissions = () => {
          const statements = managedStatements().filter((statement) => statement.action === "tool.use")
          const denied = (target: string) => ManagedPolicy.decision(statements, "tool.use", target) === "deny"
          return permissionKinds.flatMap((kind) => {
            const coverage = permissionTable.filter((rule) => rule.kind === kind).map(({ action, resource }) => {
              const prefix = `${action}:`
              const suffixes = (pattern: string) =>
                [...pattern.matchAll(/:/g)].flatMap(({ index }) =>
                  Wildcard.match(action, pattern.slice(0, index)) ? [pattern.slice(index + 1)] : [],
                )
              const rule = ManagedPolicy.match(statements, "tool.use", prefix + resource)
              const whole = rule?.effect === "deny" && (
                !resource.endsWith("*") || rule.resource === "*" ||
                suffixes(rule.resource).some((suffix) => /^[^*?]*\*$/.test(suffix) && Wildcard.match(resource, suffix))
              )
              // Check concrete resources for narrower statements using the same precedence as permission evaluation.
              const targeted = statements
                .flatMap((statement) => suffixes(statement.resource))
                .map((pattern) => pattern.replace(/[*?]/g, "x"))
                .filter((sample) => Wildcard.match(sample, resource))
              if (whole && targeted.every((sample) => denied(prefix + sample))) return "deny"
              if (whole || targeted.some((sample) => denied(prefix + sample))) return "mixed"
              return "allow"
            })
            if (coverage.every((effect) => effect === "allow")) return []
            return [{ kind, effect: coverage.every((effect) => effect === "deny") ? "deny" as const : "mixed" as const }]
          })
        }
        const skillPolicy = (id: string, managedOnly: boolean) => {
          const statements = managedOnly ? managedStatements() : ManagedPolicy.statements(loaded.entries)
          return ManagedPolicy.match(statements, "skill.use", id)?.effect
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
          liveTerminalDisabled: async () => (await ServiceHost.onlineSignal())?.aborted ?? policy.terminalDisabled,
          createSkillDraftFork: (id) => Effect.runPromise(decodeSessionID(id).pipe(
            Effect.flatMap((sessionID) => sessions.fork({ sessionID, temporary: true })),
            Effect.map((copy) => copy.id),
          )),
          hubImportEnabled: yield* Flag.enabled("hub_import"),
          terminalSource: () => Effect.runPromise(terminal.source),
          managedPermissions,
          readMessage: (input) => Effect.runPromise(sessions.message(input)),
          bindOwnSkills: policy.ownSkills,
          bindHubSkills: policy.hubSkills,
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
  {
    readonly packagesAllowed: boolean
    readonly terminalDisabled: boolean
    readonly ownSkills: ReturnType<typeof ownSkillsProfile>
    readonly hubSkills: ReturnType<typeof hubSkillsProfile>
  }
>()("@opencode/PluginProduct/Policy") {}

export function configured(allowed = true) {
  return makeGlobalNode({
    service: Policy,
    layer: Layer.effect(
      Policy,
      Effect.gen(function* () {
        const global = yield* Global.Service
        const network = yield* Effect.promise(() => ServiceHost.networkMode(global.config))
        return Policy.of({
          packagesAllowed: allowed,
          terminalDisabled: network !== "online",
          ownSkills: ownSkillsProfile(),
          hubSkills: hubSkillsProfile(),
        })
      }),
    ),
    deps: [Global.node],
  })
}

export const node = configured()
