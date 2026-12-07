import { expect, test } from "bun:test"
import { Option } from "effect"
import { decodeRpcError, rpcFailure } from "./package-changes-rpc"

test.each([
  ["package_busy", { packagePath: "/user/Plan.lgp", kind: "other_loginom_session" }, "busy"],
  ["path_exists", { path: "/user/Plan.lgp" }, "exists"],
  ["access_denied", {}, "forbidden"],
  ["copy_missing", {}, "noCopy"],
  ["copy_changed", {}, "stale"],
  ["replacement_disabled", {}, "replacementDisabled"],
  ["state_check_required", {}, "unconfirmed"],
])("uses the server RPC type %s", (type, data, expected) => {
  const failure = Option.getOrUndefined(decodeRpcError({ type, message: "Loginom", data }))

  expect(rpcFailure(failure)).toBe(expected)
})
