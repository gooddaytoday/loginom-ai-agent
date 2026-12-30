export * as Observability from "./observability.js"

import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Product } from "@loginom-ai-agent/product"
import { LayerNode } from "./effect/layer-node.js"
import { Effect, Layer, Logger, References, Schema } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { OtlpExporter, OtlpSerialization } from "effect/observability"
import { Logging } from "./observability/logging.js"
import { Otlp } from "./observability/otlp.js"

export const Options = Schema.Struct({
  endpoint: Schema.optional(Schema.String),
  headers: Schema.optional(Schema.String),
  client: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  channel: Schema.optional(Schema.String),
})
export type Options = typeof Options.Type

export function layer(
  options: Options = {
    endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    headers: process.env.OTEL_EXPORTER_OTLP_HEADERS,
  },
  fileLogger?: Logger.Logger<unknown, void>,
  // Loginom AI Agent (closed contour): asked before every export; without its consent nothing connects to the endpoint.
  admit?: Otlp.Admit,
) {
  const app = {
    client: options.client ?? Product.slug,
    version: options.version ?? "unknown",
    channel: options.channel ?? "local",
  }
  const localLoggers = Logging.loggers(app.channel === "local", app.channel, fileLogger)
  const local = Logger.layer(localLoggers, { mergeWithExisting: false }).pipe(
    Layer.provide(NodeFileSystem.layer),
    Layer.orDie,
    Layer.merge(Layer.succeed(References.MinimumLogLevel, Logging.minimumLogLevel())),
  )
  return Layer.unwrap(
    Effect.gen(function* () {
      const logs = Logger.layer(
        [...localLoggers, ...Otlp.loggers(options, app)],
        { mergeWithExisting: false },
      ).pipe(
        Layer.provide(NodeFileSystem.layer),
        Layer.provide(OtlpSerialization.layerJson),
        Layer.provide(admit ? admitted(admit) : FetchHttpClient.layer),
        Layer.provide(OtlpExporter.layerFlusher),
        Layer.orDie,
        Layer.merge(Layer.succeed(References.MinimumLogLevel, Logging.minimumLogLevel())),
      )
      return Layer.merge(logs, yield* Otlp.tracingLayer(options, app, admit))
    }),
  ).pipe(Layer.catchCause(() => local))
}

// A refused export counts as delivered, so the exporter neither retries nor keeps it.
const admitted = (admit: Otlp.Admit) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (client) =>
      HttpClient.transformResponse(
        client,
        Effect.provideService(FetchHttpClient.Fetch, (async (input: string | URL | Request, init?: RequestInit) =>
          (await admit()) ? fetch(input, init) : new Response("{}")) as typeof fetch),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer))

// Layer.suspend: constructing the loggers eagerly at module scope performs
// I/O (file logger, run id) that workerd forbids in global scope.
export const node = LayerNode.make({
  name: "observability",
  layer: Layer.suspend(() => layer()),
  deps: [],
})
