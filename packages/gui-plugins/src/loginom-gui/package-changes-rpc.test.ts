import { expect, test } from "bun:test"
import { rpcFailure } from "./package-changes-rpc"

test.each([
  ["package_busy", { packagePath: "/user/Plan.lgp", kind: "other_loginom_session" }, "busy"],
  ["path_exists", { path: "/user/Plan.lgp" }, "exists"],
  ["access_denied", {}, "forbidden"],
  ["copy_missing", {}, "noCopy"],
  ["copy_changed", {}, "stale"],
  ["state_check_required", {}, "unconfirmed"],
])("uses the server RPC type %s", (type, data, expected) => {
  expect(rpcFailure({ type, message: "Loginom", data })).toBe(expected)
})
