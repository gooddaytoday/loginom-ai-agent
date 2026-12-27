// Subprocess integration tests for `opencode run` (non-interactive mode).
// These exercise the real CLI binary against a TestLLMServer running in the
// same process. See `test/lib/cli-process.ts` for the harness — each test uses
// `opencode.run(message, opts?)` to spawn `bun src/index.ts run ...` with
// `LOGINOM_AI_AGENT_CONFIG_CONTENT` providing the test provider config inline.
import { describe, expect } from "bun:test"
import { Effect, Schema } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { mkdir } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { attachmentReceiptID } from "@loginom-ai-agent/loginom-host/attachment-receipt"
import { reply } from "../../lib/llm-server"
import { cliIt } from "../../lib/cli-process"
import { testProviderConfig } from "../../lib/test-provider"

describe("opencode run (non-interactive subprocess)", () => {
  for (const cliRoot of [false, true]) {
    cliIt.live(
      `rejects invalid Loginom attachment groups before sending a prompt (CLI_ROOT=${cliRoot})`,
      ({ llm, opencode, home }) =>
        Effect.gen(function* () {
          const env = {
            LOGINOM_AI_AGENT_DB: `${home}/attachments.sqlite`,
            ...(cliRoot ? { LOGINOM_AI_AGENT_CLI_ROOT: `${home}/profile` } : {}),
          }
          for (const scenario of [
            { names: Array.from({ length: 9 }, (_, i) => `data${i}.csv`), error: /9 > 8.*split/i },
            { names: ["dirA/Data.csv", "dirB/data.CSV"], error: /same filename.*data\.csv.*rename/i },
          ]) {
            const paths = scenario.names.map((name) => `${home}/${name}`)
            for (const file of paths) yield* Effect.promise(() => Bun.write(file, "amount\n1\n"))
            yield* llm.text("the attachments should have been rejected")
            const result = yield* opencode.run("inspect these files", {
              extraArgs: [...paths.flatMap((file) => ["--file", file]), "--"],
              env,
            })
            opencode.expectExit(result, 1)
            expect(result.stderr).toMatch(scenario.error)
          }
          expect(yield* llm.hits).toHaveLength(0)
          const sessions = yield* opencode.spawn(["session", "list", "--format", "json"], { env })
          opencode.expectExit(sessions, 0)
          expect(sessions.stdout.trim()).toBe("")
        }),
      60_000,
    )
  }

  cliIt.live(
    "accepts eight data files plus a package, local receipt and directory",
    ({ llm, opencode, home }) =>
      Effect.gen(function* () {
        const files = [
          ...Array.from({ length: 8 }, (_, i) => `${home}/data${i}.csv`),
          `${home}/scenario.lgp`,
          `${home}/binary.xls`,
        ]
        for (const file of files) yield* Effect.promise(() => Bun.write(file, "amount\n1\n"))
        const directory = `${home}/folder`
        yield* Effect.promise(() => mkdir(directory))
        yield* llm.text("attachments received")
        const result = yield* opencode.run("inspect these files", {
          extraArgs: [...files.flatMap((file) => ["--file", file]), "--file", directory, "--"],
        })
        opencode.expectExit(result, 0)
        expect(result.stdout).toContain("attachments received")
      }),
    60_000,
  )

  cliIt.live(
    "keeps todowrite in provider requests outside standalone CLI",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("planning remains available")
        opencode.expectExit(yield* opencode.run("say hi"), 0)
        const requests = (yield* llm.hits).filter((hit) => Array.isArray(hit.body.tools) && hit.body.tools.length > 0)
        expect(requests.length).toBeGreaterThan(0)
        for (const request of requests) {
          expect(request.body.tools).toContainEqual(
            expect.objectContaining({ function: expect.objectContaining({ name: "todowrite" }) }),
          )
        }
      }),
    60_000,
  )

  for (const cliRoot of [false, true]) {
    for (const command of [undefined, "inspect-lgp"]) {
      cliIt.live(
        `stores an attached Loginom package as a local path (CLI_ROOT=${cliRoot}, command=${command ?? "none"})`,
        ({ llm, opencode, home }) =>
          Effect.gen(function* () {
            const file = `${home}/Сценарий test.LGP`
            yield* Effect.promise(() => Bun.write(file, "<Package>private-lgp-byte-marker</Package>"))
            yield* llm.text("package path received")
            const env = {
              ...(cliRoot ? { LOGINOM_AI_AGENT_CLI_ROOT: `${home}/profile` } : {}),
              LOGINOM_AI_AGENT_DB: `${home}/profile-test.sqlite`,
              LOGINOM_AI_AGENT_CONFIG_CONTENT: JSON.stringify({
                ...testProviderConfig(llm.url),
                command: { "inspect-lgp": { template: "Document the attached package." } },
              }),
            }
            const result = yield* opencode.run("document the package", {
              format: "json",
              command,
              extraArgs: ["--file", file, "--"],
              env,
            })
            opencode.expectExit(result, 0)
            const sessionID = opencode.parseJsonEvents(result.stdout)[0]?.sessionID
            if (typeof sessionID !== "string") throw Error("CLI did not emit a session ID")
            const exported = yield* opencode.spawn(["export", sessionID], { env })
            opencode.expectExit(exported, 0)
            const transcript = Schema.decodeUnknownSync(Schema.Struct({ messages: Schema.Array(SessionV1.WithParts) }))(
              Schema.decodeUnknownSync(Schema.UnknownFromJsonString)(exported.stdout),
            )
            const attachments = transcript.messages
              .filter((message) => message.info.role === "user")
              .flatMap((message) => message.parts)
              .filter((part) => part.type === "file")
            expect(attachments).toMatchObject([
              { url: pathToFileURL(file).href, mime: "application/x-loginom-package", filename: "Сценарий test.LGP" },
            ])
            const inputs = JSON.stringify(yield* llm.inputs)
            expect(inputs).toContain(`Attached Loginom package path: ${file}`)
            expect(inputs).not.toContain("private-lgp-byte-marker")
          }),
        60_000,
      )
    }
  }

  cliIt.live(
    "keeps small binary data attachments out of provider requests using owned local references",
    ({ llm, opencode, home }) =>
      Effect.gen(function* () {
        const files = ["Продажи %#.XLS", "source.db", "dataset.lgd"]
        const bytes = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0xff, 0x80])
        for (const name of files) yield* Effect.promise(() => Bun.write(`${home}/${name}`, bytes))
        yield* llm.text("data references received")
        const env = {
          LOGINOM_AI_AGENT_CLI_ROOT: `${home}/profile`,
          LOGINOM_AI_AGENT_DB: `${home}/binary-test.sqlite`,
        }
        const result = yield* opencode.run("inspect the attached data", {
          format: "json",
          extraArgs: [...files.flatMap((name) => ["--file", `${home}/${name}`]), "--"],
          env,
        })
        opencode.expectExit(result, 0)
        const sessionID = opencode.parseJsonEvents(result.stdout)[0]?.sessionID
        if (typeof sessionID !== "string") throw Error("CLI did not emit a session ID")
        const exported = yield* opencode.spawn(["export", sessionID], { env })
        opencode.expectExit(exported, 0)
        const transcript = Schema.decodeUnknownSync(Schema.Struct({ messages: Schema.Array(SessionV1.WithParts) }))(
          Schema.decodeUnknownSync(Schema.UnknownFromJsonString)(exported.stdout),
        )
        const attachments = transcript.messages
          .filter((message) => message.info.role === "user")
          .flatMap((message) => message.parts)
          .filter((part) => part.type === "file")
        expect(attachments).toHaveLength(files.length)
        const inputs = JSON.stringify(yield* llm.inputs)
        for (const [index, part] of attachments.entries()) {
          const file = `${home}/${files[index]}`
          expect(part.url).toBe(pathToFileURL(file).href)
          expect(part.mime).toBe("text/plain")
          const id = attachmentReceiptID(part.source?.type === "file" ? part.source.text.value : undefined)
          if (!id) throw Error("Missing original attachment receipt")
          const owner = yield* Effect.promise(() =>
            Bun.file(`${home}/.local/state/loginom-ai-agent/attachment-receipts-v1/${id}.owner`).json(),
          )
          expect(owner).toEqual({ session: sessionID, message: part.messageID })
          expect(inputs).toContain(`Attached local data reference: ${file}`)
        }
        expect(inputs).not.toContain(bytes.toString("base64"))
        expect(inputs).not.toContain("data:application/")
      }),
    60_000,
  )

  cliIt.live(
    "forwards --file attachments when running a command",
    ({ llm, opencode, home }) =>
      Effect.gen(function* () {
        const file = `${home}/attached.txt`
        yield* Effect.promise(() => Bun.write(file, "command-attachment-unique-content"))
        yield* llm.text("attachment received")
        const result = yield* opencode.run("inspect the attachment", {
          command: "inspect-file",
          extraArgs: ["--file", file, "--"],
          env: {
            LOGINOM_AI_AGENT_CONFIG_CONTENT: JSON.stringify({
              ...testProviderConfig(llm.url),
              command: { "inspect-file": { template: "Explain the attached text." } },
            }),
          },
        })
        opencode.expectExit(result, 0)
        expect(JSON.stringify(yield* llm.inputs)).toContain("command-attachment-unique-content")
      }),
    60_000,
  )

  // Happy path: prompt completes, output reaches stdout, process exits 0.
  // If this fails, all the others likely will too — debug here first.
  cliIt.concurrent(
    "exits 0 and writes the response to stdout on a successful prompt",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("hello from the test llm")
        const result = yield* opencode.run("say hi")
        opencode.expectExit(result, 0)
        expect(result.stdout).toBe("hello from the test llm\n")
      }),
    60_000,
  )

  cliIt.concurrent(
    "prints each completed text part in order around a tool continuation",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("  before tool  ").tool("bash", {
            command: "printf tool-output",
            description: "Print deterministic output",
          }),
        )
        yield* llm.text("  after tool  ")

        const result = yield* opencode.run("use a tool", {
          extraArgs: ["--dangerously-skip-permissions"],
        })

        opencode.expectExit(result, 0)
        expect(result.stdout).toBe("before tool\nafter tool\n")
      }),
    60_000,
  )

  cliIt.concurrent(
    "prints reasoning before text only with --thinking",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.reason("  considering  ", { text: "  answer  " })
        const thinking = yield* opencode.run("think", { extraArgs: ["--thinking"] })
        opencode.expectExit(thinking, 0)
        expect(thinking.stdout).toBe("Thinking: considering\nanswer\n")

        yield* llm.reason("hidden", { text: "visible" })
        const plain = yield* opencode.run("think again")
        opencode.expectExit(plain, 0)
        expect(plain.stdout).toBe("visible\n")
      }),
    60_000,
  )

  // Regression for #27371: an unknown model used to hang the process forever
  // waiting on a session.status === idle event that never arrived. The fix
  // makes the SDK call surface an error promptly so the process exits nonzero.
  // We assert nonzero exit AND wall-clock under the harness timeout — a hang
  // would expire the timeout and produce a different (signal-killed) failure.
  // Keep competing CLI startups out of this wall-clock assertion on busy CI runners.
  cliIt.live(
    "exits nonzero promptly when the model is unknown (regression for #27371)",
    ({ opencode }) =>
      Effect.gen(function* () {
        const result = yield* opencode.run("say hi", {
          model: "test/nonexistent-model",
          timeoutMs: 15_000,
        })
        expect(result.exitCode).not.toBe(0)
        expect(result.durationMs).toBeLessThan(15_000)
      }),
    30_000,
  )

  // The SDK synthesizes a finish without a terminal reason for this SSE error.
  // Retry that incomplete provider turn while preserving previous output.
  cliIt.concurrent(
    "incomplete stream preserves previous output and retries",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("partial response").tool("bash", {
            command: "printf tool",
            description: "Print deterministic output",
          }),
        )
        yield* llm.fail("upstream provider exploded mid-stream")
        yield* llm.text("recovered")
        const result = yield* opencode.run("trigger midstream error", { timeoutMs: 30_000 })
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toBe("partial response\nrecovered\n")
        expect(result.stderr).not.toContain("upstream provider exploded mid-stream")
      }),
    60_000,
  )

  // --format json puts one JSON object per line on stdout for each emitted
  // event. Consumers (CI scripts, tooling) parse this stream. Asserts the
  // shape so a future event-emit change has to update this expectation.
  cliIt.concurrent(
    "--format json emits parseable line-delimited JSON to stdout",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.text("structured output")
        const result = yield* opencode.run("say hi", { format: "json" })
        opencode.expectExit(result, 0)

        const events = opencode.parseJsonEvents(result.stdout).filter(event => event.type !== "session.status")
        expect(events.length).toBeGreaterThan(0)
        for (const evt of events) {
          expect(typeof evt.type).toBe("string")
          expect(typeof evt.sessionID).toBe("string")
        }
        expect(events.map((event) => event.type)).toEqual(["step_start", "text", "step_finish"])
        expect(events.map(({ timestamp: _, sessionID: __, ...event }) => event)).toEqual([
          { type: "step_start", part: expect.objectContaining({ type: "step-start" }) },
          {
            type: "text",
            part: expect.objectContaining({ type: "text", text: "structured output" }),
          },
          { type: "step_finish", part: expect.objectContaining({ type: "step-finish" }) },
        ])
        expect(result.stdout.endsWith("\n")).toBe(true)
        expect(
          result.stdout
            .split("\n")
            .slice(0, -1)
            .every((line) => line.length > 0),
        ).toBe(true)
      }),
    60_000,
  )

  cliIt.live(
    "--format json retains a provider retry after a successful request",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.error(429, { error: { message: "rate limit reached", type: "rate_limit_error" } })
        yield* llm.text("recovered")
        const result = yield* opencode.run("retry once", { format: "json", timeoutMs: 30_000 })
        opencode.expectExit(result, 0)
        expect(opencode.parseJsonEvents(result.stdout)).toEqual(expect.arrayContaining([
          expect.objectContaining({ type: "session.status", status: { type: "busy" } }),
          expect.objectContaining({ type: "session.status", status: expect.objectContaining({ type: "retry" }) }),
          expect.objectContaining({ type: "session.status", status: { type: "idle" } }),
          expect.objectContaining({ type: "text", part: expect.objectContaining({ text: "recovered" }) }),
        ]))
      }),
    60_000,
  )

  cliIt.concurrent(
    "--format json emits a pure error record for a rejected prompt request",
    ({ opencode }) =>
      Effect.gen(function* () {
        const result = yield* opencode.run("use an unknown model", {
          model: "test/nonexistent-model",
          format: "json",
        })

        expect(result.exitCode).not.toBe(0)
        const events = opencode.parseJsonEvents(result.stdout)
        expect(events.map((event) => event.type)).toEqual(["error"])
        expect(events[0]).toEqual({
          type: "error",
          timestamp: expect.any(Number),
          sessionID: expect.any(String),
          error: expect.any(Object),
        })
        expect(result.stdout.split("\n").filter(Boolean)).toHaveLength(1)
      }),
    30_000,
  )

  cliIt.concurrent(
    "--format json preserves reasoning, tool, and continuation ordering",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().reason("reasoning").text("before").tool("bash", {
            command: "printf tool",
            description: "Print deterministic output",
          }),
        )
        yield* llm.text("after")

        const result = yield* opencode.run("exercise json records", {
          format: "json",
          extraArgs: ["--thinking", "--dangerously-skip-permissions"],
        })

        expect(result.exitCode).toBe(0)
        const events = opencode.parseJsonEvents(result.stdout).filter(event => event.type !== "session.status")
        expect(events.map((event) => event.type)).toEqual([
          "step_start",
          "reasoning",
          "text",
          "tool_use",
          "step_finish",
          "step_start",
          "text",
          "step_finish",
        ])
        expect(events.find((event) => event.type === "reasoning")?.part).toEqual(
          expect.objectContaining({ type: "reasoning", text: "reasoning" }),
        )
        expect(events.find((event) => event.type === "tool_use")?.part).toEqual(
          expect.objectContaining({
            type: "tool",
            tool: "bash",
            state: expect.objectContaining({ status: "completed" }),
          }),
        )
        expect(
          result.stdout
            .split("\n")
            .slice(0, -1)
            .every((line) => line.startsWith("{")),
        ).toBe(true)
      }),
    60_000,
  )

  cliIt.concurrent(
    "--format json retries an incomplete stream without a successful step finish",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("partial json").tool("bash", {
            command: "printf tool",
            description: "Print deterministic output",
          }),
        )
        yield* llm.fail("provider failed")
        yield* llm.text("recovered")
        const result = yield* opencode.run("fail after output", { format: "json" })

        const events = opencode.parseJsonEvents(result.stdout).filter(event => event.type !== "session.status")
        expect(result.exitCode).toBe(0)
        expect(events.map((event) => event.type)).toEqual([
          "step_start",
          "text",
          "tool_use",
          "step_finish",
          "step_start",
          "step_start",
          "text",
          "step_finish",
        ])
        expect(events[1]?.part).toEqual(expect.objectContaining({ type: "text", text: "partial json" }))
        expect(opencode.parseJsonEvents(result.stdout)).toContainEqual(
          expect.objectContaining({
            type: "session.status",
            status: expect.objectContaining({ type: "retry", attempt: 1 }),
          }),
        )
        expect(events[6]?.part).toEqual(expect.objectContaining({ type: "text", text: "recovered" }))
        expect(events.at(-1)?.part).toEqual(expect.objectContaining({ type: "step-finish", reason: "stop" }))
      }),
    60_000,
  )

  cliIt.concurrent(
    "rejects requested permissions by default and allows them with the dangerous flag",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.tool("bash", { command: "rm -f denied-file", description: "Remove a test file" })
        yield* llm.text("continued after rejection")
        const denied = yield* opencode.run("request permission", { permission: { bash: "ask" } })
        opencode.expectExit(denied, 0)
        expect(denied.stderr).toContain("permission requested: bash")
        expect(denied.stdout).toBe("")

        yield* llm.reset
        yield* llm.tool("bash", { command: "rm -f allowed-file", description: "Remove a test file" })
        yield* llm.text("continued after approval")
        const allowed = yield* opencode.run("request permission", {
          permission: { bash: "ask" },
          extraArgs: ["--dangerously-skip-permissions"],
        })
        opencode.expectExit(allowed, 0)
        expect(allowed.stderr).not.toContain("permission requested: bash")
        expect(allowed.stdout).toContain("continued after approval")

        yield* llm.reset
        yield* llm.tool("bash", { command: "touch explicitly-denied", description: "Create a denied marker" })
        yield* llm.text("continued after explicit denial")
        const explicitlyDenied = yield* opencode.run("request denied permission", {
          permission: { bash: "deny" },
          extraArgs: ["--dangerously-skip-permissions"],
        })
        opencode.expectExit(explicitlyDenied, 0)
        expect(explicitlyDenied.stdout).toContain("continued after explicit denial")
        expect(yield* Effect.promise(() => Bun.file(`${home}/explicitly-denied`).exists())).toBe(false)
      }),
    60_000,
  )

  cliIt.live(
    "attach mode sends client-local file contents without a shared path",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        const source = `${home}/client-only.txt`
        const sentinel = "client-only attachment sentinel"
        yield* Effect.promise(() => Bun.write(source, sentinel))
        yield* llm.text("attachment received")
        const server = yield* opencode.serve()

        const result = yield* opencode.run("read the attachment", {
          extraArgs: ["--attach", server.url, `--file=${source}`, "--"],
        })

        opencode.expectExit(result, 0)
        const input = JSON.stringify(yield* llm.inputs)
        expect(input).toContain(sentinel)
        expect(input).not.toContain(`file://${source}`)
      }),
    60_000,
  )

  cliIt.concurrent(
    "attach mode rejects local directories before prompt admission",
    ({ home, opencode }) =>
      Effect.gen(function* () {
        const result = yield* opencode.run("read the directory", {
          extraArgs: ["--attach", "http://127.0.0.1:1", `--file=${home}`, "--"],
        })

        expect(result.exitCode).not.toBe(0)
        expect(result.stderr).toContain("Cannot attach local directory without a shared filesystem")
      }),
    30_000,
  )

  cliIt.live(
    "SIGINT interrupts an active non-interactive run without leaking the process",
    ({ llm, opencode }) =>
      Effect.gen(function* () {
        yield* llm.hang
        const run = yield* opencode.startRun("wait forever")
        yield* llm.wait(1)
        run.interrupt()
        const result = yield* run.result

        expect(result.exitCode).not.toBe(0)
        expect(result.durationMs).toBeLessThan(30_000)
      }),
    30_000,
  )
})
