import { expect, test } from "bun:test"
import { runStudioEval } from "./run"
import { attempt } from "./attempt"

test("the normal VAR-05 selection checks the installed product before invoking the CLI", async () => {
  const execution = await runStudioEval(["--id", "VAR-05"], (sha, id, probe) =>
    attempt(sha, id, probe, { env: { STUDIO_EVAL_PRODUCT_SHA: "1".repeat(40) } }), () => "2".repeat(40))
  expect(execution.exitCode).toBe(2)
  expect(execution.output).toMatchObject({
    selected: [{ id: "VAR-05", area: "variables" }],
    results: [{ outcome: "ERROR", reasons: ["preflight: STUDIO_EVAL_CLI is required"] }],
  })
})
