import { modelServerSecretMinLength } from "@loginom-ai-agent/loginom-host/model-server-key"
import { ModelID, ModelServerRpc } from "@loginom-ai-agent/loginom-host/model-server-rpc"
import { NetworkGate } from "@loginom-ai-agent/product/network-gate"
import type { RpcHandlers } from "@opencode/plugin/effect/rpc"
import type { ConfigProvider } from "@opencode/schema/config/provider"
import { Effect, Schema } from "effect"
import { resolveModelServer } from "./model-server-network"
import { modelServerID, modelServerProvider } from "./model-server-provider"
import { refusedAddress } from "./network-address"

const response = Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) })

function addressOf(address: string) {
  const url = URL.parse(address.trim())
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    /[?#]|\{(?:env|file):/u.test(url.href)
  )
    return
  return url.href.replace(/\/+$/u, "")
}

async function readModels(reply: Response) {
  if (!reply.ok || !reply.body) throw new Error("Model discovery failed")
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ""
  for await (const chunk of reply.body) {
    bytes += chunk.byteLength
    if (bytes > 2_000_000) throw new Error("Model catalog is too large")
    text += decoder.decode(chunk, { stream: true })
  }
  return Schema.decodeUnknownSync(response)(JSON.parse(text + decoder.decode())).data
}

/** Nobody answered at the address, unlike a refused key, a certificate or a strange catalog. */
const silent = (error: unknown) =>
  error instanceof Error &&
  // `node:http` ends a request at its deadline with an AbortError caused by the TimeoutError.
  ([error, error.cause].some((reason) => reason instanceof Error && reason.name === "TimeoutError") ||
    ("code" in error &&
      /^(?:ECONN|ENETUNREACH$|EHOSTUNREACH$|ETIMEDOUT$|ENOTFOUND$|EAI_)/.test(String(error.code))))

const usable = Schema.is(ModelID)

function withoutSecretIDs(ids: readonly string[], key?: string) {
  const secret = key?.trim()
  if (!secret || secret.length < modelServerSecretMinLength) return ids
  const matchesSecret = new RegExp(RegExp.escape(secret), "iu")
  return ids.filter((id) => !matchesSecret.test(id))
}

export function modelServerHandlers(options: {
  catalogAvailable: Effect.Effect<boolean>
  /** Without an address-derived ID, reports whether the setup action can be offered. */
  allowed: (id?: string) => Effect.Effect<boolean>
  save: (
    id: string,
    provider: ConfigProvider.Info,
    key: string | undefined,
    /** The server that leaves in the same edit; without `key` its key moves here. */
    replaces: string | undefined,
  ) => Effect.Effect<string | undefined, unknown>
  remove: (id: string) => Effect.Effect<"modelServerRemoveProfileFailed" | "modelServerDenied" | undefined, unknown>
}) {
  return {
    catalogAvailable: () =>
      Effect.gen(function* () {
        return { ok: true, value: yield* options.catalogAvailable, connectAllowed: yield* options.allowed() } as const
      }),
    discover: (input) =>
      Effect.gen(function* () {
        const baseURL = addressOf(input.address)
        if (!baseURL) return { ok: false, issue: "modelServerAddressInvalid" }
        if (!(yield* options.allowed(modelServerID(baseURL)))) return { ok: false, issue: "modelServerDenied" }
        const allowed = yield* Effect.promise(() => refusedAddress(baseURL))
        if (allowed) return { ok: false, issue: "modelServerAddressNotAllowed", allowed }
        return yield* Effect.promise(async (signal) => {
          try {
            using _attempt = NetworkGate.attempt(baseURL)
            const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
            const target = await resolveModelServer(`${baseURL}/models`, deadline)
            if (!target.ok) return target
            const reply = await target.request({
              signal: deadline,
              headers: input.key ? { Authorization: `Bearer ${input.key}` } : undefined,
            })
            const entries = await readModels(reply)
            const ids = entries.map((entry) => entry.id).filter(usable)
            const models = [...new Set(withoutSecretIDs(ids, input.key))].slice(0, 4096)
            if (models.length === 0) return { ok: false, issue: "modelServerNoModels" } as const
            return { ok: true, value: models } as const
          } catch (error) {
            return { ok: false, issue: silent(error) ? "modelServerUnreachable" : "modelServerDiscoveryFailed" } as const
          }
        })
      }),
    save: (input) =>
      Effect.gen(function* () {
        const baseURL = addressOf(input.address)
        if (!baseURL) return { ok: false, issue: "modelServerAddressInvalid" }
        if (!input.models.every(usable)) return { ok: false, issue: "modelServerSaveFailed" }
        const models = withoutSecretIDs(input.models, input.key)
        if (models.length === 0) return { ok: false, issue: "modelServerNoModels" }
        const allowed = yield* Effect.promise(() => refusedAddress(baseURL))
        if (allowed) return { ok: false, issue: "modelServerAddressNotAllowed", allowed }
        const verdict = yield* Effect.tryPromise({
          try: (signal) =>
            resolveModelServer(baseURL, AbortSignal.any([signal, AbortSignal.timeout(10_000)])),
          catch: () => ({ ok: false, issue: "modelServerAddressInvalid" }) as const,
        }).pipe(Effect.catch(Effect.succeed))
        if (!verdict.ok) return verdict
        return yield* options
          .save(modelServerID(baseURL), modelServerProvider(baseURL, models), input.key || undefined, input.replaces)
          .pipe(
            Effect.map((providerID) =>
              providerID
                ? ({ ok: true, value: { providerID } } as const)
                : ({ ok: false, issue: "modelServerDenied" } as const),
            ),
            Effect.catchCause(() => Effect.succeed({ ok: false, issue: "modelServerSaveFailed" } as const)),
          )
      }),
    remove: ({ providerID }) =>
      options.remove(providerID).pipe(
        Effect.map((issue) => (issue ? ({ ok: false, issue } as const) : ({ ok: true, value: true } as const))),
        Effect.catchCause(() => Effect.succeed({ ok: false, issue: "modelServerRemoveFailed" } as const)),
      ),
  } satisfies RpcHandlers<typeof ModelServerRpc>
}
