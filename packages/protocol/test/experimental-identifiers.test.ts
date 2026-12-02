import { expect, test } from "bun:test"
import { OpenApi } from "effect/http-api"
import { ClientApi } from "../src/client.js"

const methods = ["get", "put", "post", "delete", "patch", "head", "options", "trace"] as const

test("routes under /api/experimental, and only those, have experimental.* identifiers", () => {
  const operations = Object.entries(OpenApi.fromApi(ClientApi).paths).flatMap(([path, item]) =>
    methods.flatMap((method) => {
      const operation = item[method]
      return operation ? [{ path, identifier: operation.operationId }] : []
    }),
  )
  const offenders = operations
    .filter(
      ({ path, identifier }) =>
        (path === "/api/experimental" || path.startsWith("/api/experimental/")) !==
        identifier.startsWith("experimental."),
    )
    .map(({ path, identifier }) => `${identifier} ${path}`)

  expect(operations.length).toBeGreaterThan(100)
  expect(offenders).toEqual([])
})

test("checked session tree routes are exposed only as experimental", () => {
  const paths = OpenApi.fromApi(ClientApi).paths
  const tree = paths["/api/experimental/session/{sessionID}/tree"]
  const description = "Experimental: may change without compatibility guarantees."

  expect(paths["/api/session/{sessionID}/tree"]).toBeUndefined()
  expect(tree?.get).toMatchObject({ operationId: "experimental.session.tree.get", description })
  expect(tree?.delete).toMatchObject({ operationId: "experimental.session.tree.remove", description })
})
