import { expect } from "bun:test"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect, Layer, Result } from "effect"
import { Auth } from "@/auth"
import { Plugin } from "@/plugin"
import { InstanceStore } from "@/project/instance-store"
import { ProviderAuth } from "@/provider/auth"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const providerID = ProviderV2.ID.make("test-oauth")
const input = { providerID, method: 0 }
const pendingTtlMs = 600

const it = testEffect(
  ProviderAuth.makeLayer(pendingTtlMs).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Auth.Service, { set: () => Effect.void }),
        Layer.mock(Plugin.Service, {
          list: () =>
            Effect.succeed([
              {
                auth: {
                  provider: providerID,
                  methods: [
                    {
                      type: "oauth",
                      label: "OAuth",
                      authorize: async () => ({
                        url: "https://example.com/oauth",
                        instructions: "Finish OAuth",
                        method: "code",
                        callback: async () => ({ type: "success", key: "test-key" }),
                      }),
                    },
                  ],
                },
              },
            ]),
        }),
      ),
    ),
  ),
)

it.instance("expires an abandoned OAuth attempt after disposing the instance", () =>
  Effect.gen(function* () {
    const auth = yield* ProviderAuth.Service
    const store = yield* InstanceStore.Service
    const { directory } = yield* TestInstance
    const authorization = yield* auth.authorize(input)
    if (!authorization) throw new Error("Expected OAuth authorization")

    yield* store.disposeDirectory(directory)
    yield* Effect.sleep(pendingTtlMs + 20)

    const result = yield* auth
      .callback({ ...input, attempt: authorization.attempt, code: "test-code" })
      .pipe(Effect.result)
    expect(result).toEqual(Result.fail(new ProviderAuth.OauthMissing({ providerID })))
  }),
)

it.instance("keeps the replacement OAuth attempt past the previous attempt's deadline", () =>
  Effect.gen(function* () {
    const auth = yield* ProviderAuth.Service
    const first = yield* auth.authorize(input)
    if (!first) throw new Error("Expected first OAuth authorization")
    const afterFirstDeadline = Bun.sleep(pendingTtlMs + 20)
    yield* Effect.sleep(pendingTtlMs / 2)

    const stillPending = yield* auth.callback({ ...input, attempt: first.attempt }).pipe(Effect.result)
    expect(stillPending).toEqual(Result.fail(new ProviderAuth.OauthCodeMissing({ providerID })))
    const replacement = yield* auth.authorize(input)
    if (!replacement) throw new Error("Expected replacement OAuth authorization")
    yield* Effect.promise(() => afterFirstDeadline)

    yield* auth.callback({ ...input, attempt: replacement.attempt, code: "test-code" })
  }),
)
