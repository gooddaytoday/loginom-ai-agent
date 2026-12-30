import { expect, test } from "bun:test"
import { hostFailure } from "../src/errors"

test("the Host serializes the lost Secret Service key code", () => {
  const failure = new Error("LOGINOM_CREDENTIAL_KEY_MISSING", { cause: "synthetic private detail" })
  expect(hostFailure(failure)).toEqual({ error: "LOGINOM_CREDENTIAL_KEY_MISSING" })
})
