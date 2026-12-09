import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { DashboardSession } from "@/product/dashboard-session"
import { Cause, Effect, Exit } from "effect"
import { LoginomHost } from "@loginom-ai-agent/loginom-host/adapter"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageID, PartID, SessionID } from "@/session/schema"
import type { Skill } from "@/skill"
import { turnLifecycle } from "../../src/product/turn-lifecycle"

const sessionID = SessionID.make("ses_turn_lifecycle")
const taskMessageID = MessageID.ascending()
const digest = "a".repeat(64)

type Request = { method: string; input: unknown }

function connect(options: { acquire?: "ready" | "refused"; scope?: "request" | "apply" } = {}) {
  const requests: Request[] = []
  let receive: ((event: { data: unknown }) => void) | undefined
  LoginomHost.connect({
    start() {},
    on(_event, listener) {
      receive = listener
    },
    postMessage(value) {
      const { id, method, input } = value as { id: string; method: string; input: unknown }
      requests.push({ method, input })
      if (method === "acquire" && options.acquire === "refused")
        return receive?.({ data: { id, error: "LOGINOM_HOST_NOT_READY" } })
      if (method === "scope" && (input as { mode?: string }).mode === options.scope)
        return receive?.({ data: { id, error: "LOGINOM_SCOPE_DENIED" } })
      const result =
        method === "acquire" ? { generation: 4 } : method === "scope" ? (input as { scope: unknown }).scope : {}
      receive?.({ data: { id, generation: 4, result } })
    },
  })
  return requests
}

afterEach(() => LoginomHost.disconnect())

const unused = new Proxy({}, { get: () => () => Effect.die("unexpected call") })
function fakes(directory = "/fixture/project") {
  const written: { kind: "message" | "part"; value: unknown }[] = []
  const sessions = {
    getForExecution: () => Effect.succeed({ id: sessionID, directory }),
    updateMessage: (value: unknown) => Effect.sync(() => void written.push({ kind: "message", value })),
    updatePart: (value: unknown) => Effect.sync(() => void written.push({ kind: "part", value })),
  }
  return { written, input: { sessionID, sessions, agents: unused, permission: unused } as never }
}

const acquire = () => {
  const { written, input } = fakes()
  return { written, run: turnLifecycle.acquireRun(input) }
}

function recoveryHistory(reminded: boolean): SessionV1.WithParts[] {
  const messageID = MessageID.ascending()
  const base = { sessionID, messageID }
  const tool = (callID: string, action: string): SessionV1.ToolPart => ({
    ...base,
    id: PartID.ascending(),
    type: "tool",
    tool: "loginom_dock_browser_recovery",
    callID,
    state: {
      status: "completed",
      input: { action },
      output: JSON.stringify({ phase: "browser", operation_id: "op-1" }),
      title: "recovery",
      metadata: {},
      time: { start: 1, end: 2 },
    },
  })
  const reminder: SessionV1.TextPart = {
    ...base,
    id: PartID.ascending(),
    type: "text",
    text: "reminder",
    synthetic: true,
    metadata: { browser_recovery_reminder: "start-call" },
  }
  return [
    {
      info: { ...user, id: taskMessageID, time: { created: 0 } },
      parts: [{ id: PartID.ascending(), sessionID, messageID: taskMessageID, type: "text", text: "recover" }],
    },
    {
      info: { id: messageID, sessionID, role: "assistant", parentID: taskMessageID, time: { created: 1 } } as SessionV1.Assistant,
      parts: [tool("start-call", "start"), ...(reminded ? [reminder] : [])],
    },
  ]
}

const user = {
  id: MessageID.ascending(),
  sessionID,
  role: "user",
  agent: "build",
  model: { providerID: "test", modelID: "m" },
  time: { created: 3 },
} as unknown as SessionV1.User
const session = { id: sessionID } as never

describe("turnLifecycle", () => {
  test("quality reviews select package-linter while scenario documentation keeps package-docs", async () => {
    connect()
    const { run } = acquire()
    const system = await Effect.runPromise(Effect.scoped(run.pipe(Effect.map((turn) => turn.system()))))
    const prompt = system.join("\n")
    expect(prompt).toContain("use package-linter if available")
    expect(prompt).toContain("If package-linter is unavailable, report that it is missing; do not substitute package-docs")
    expect(prompt).toContain("Do not activate package-docs or loginom-automation merely to produce a quality review")
    expect(prompt).toContain("other than quality assessment or linting, always activate package-docs")
  })

  test("offline local package improvement uses package-beautify with a Host available", async () => {
    const requests = connect()
    const { run } = acquire()
    const system = await Effect.runPromise(
      Effect.scoped(run.pipe(Effect.map((turn) => turn.system(["read", "bash", "skill", "loginom_dock_prepare"])))),
    )
    const prompt = system.join("\n")
    expect(prompt).toContain(
      "For a request explicitly limited to offline improvement of an existing local .lgp file, use package-beautify if available.",
    )
    expect(prompt).toContain("Leave Loginom, loginom-automation, package-docs and Dock inactive for this workflow.")
    expect(prompt).toContain("If package-beautify is unavailable, report that it is required.")
    expect(prompt).toContain(
      "After the user approves the rework plan, save a new .lgp and Markdown change report alongside it.",
    )
    expect(prompt).toContain(
      "To create, change or execute a scenario in Loginom, first activate the bundled loginom-automation skill.",
    )
    expect(system.some((line) => line.startsWith("Для работы со сценарием начни с loginom_dock_prepare:"))).toBe(true)
    expect(requests.map((request) => request.method)).toEqual(["acquire", "release"])
  })

  test("only a catalog with loginom_dock_prepare but no browser Dock tools tells the model to prepare first", async () => {
    connect()
    const { run } = acquire()
    const line =
      "Для работы со сценарием начни с loginom_dock_prepare: остальные loginom_dock_* появятся после подготовки; из истории их не вызывай."
    const systems = await Effect.runPromise(
      Effect.scoped(
        run.pipe(
          Effect.map((turn) => [
            turn.system(["read", "loginom_find", "loginom_dock_diagnostics", "loginom_dock_prepare"]),
            turn.system(["loginom_dock_diagnostics", "loginom_dock_prepare", "loginom_dock_action_describe"]),
            turn.system(["read", "skill", "loginom_find", "loginom_dock_diagnostics"]),
            turn.system(),
          ]),
        ),
      ),
    )
    expect(systems.map((system) => system.includes(line))).toEqual([true, false, false, false])
    LoginomHost.disconnect()
    const { run: offline } = acquire()
    expect(
      await Effect.runPromise(Effect.scoped(offline.pipe(Effect.map((turn) => turn.system(["loginom_dock_prepare"]))))),
    ).toEqual([])
  })

  for (const failure of ["write", "permission", "request", "apply", "revert", "image", "applied"] as const)
    test(
      failure === "write"
        ? "an inherited grant whose DB write fails after the Host applied it stops the loop"
        : failure === "image"
          ? "an image-only message inherits the grant on an ignored synthetic carrier part"
          : failure === "applied"
            ? "an inherited grant carries the current bundled skill digest"
            : failure === "revert"
              ? "an activation behind the revert boundary is not inherited"
              : `a ${failure === "permission" ? "permission" : "host " + failure} refusal leaves the inherited task on default without a write or a retry`,
      async () => {
        const requests = connect({ scope: failure === "request" || failure === "apply" ? failure : undefined })
        const first = MessageID.ascending()
        const answer = MessageID.ascending()
        const next = MessageID.ascending()
        const text = (messageID: MessageID, created: number, value: string): SessionV1.WithParts => ({
          info: { ...user, id: messageID, time: { created } } as SessionV1.User,
          parts: [{ id: PartID.ascending(), sessionID, messageID, type: "text", text: value }],
        })
        const history: SessionV1.WithParts[] = [
          text(first, 1, "Построй сценарий"),
          {
            info: { id: answer, sessionID, role: "assistant", parentID: first, time: { created: 2 } } as SessionV1.Assistant,
            parts: [
              {
                id: PartID.ascending(),
                sessionID,
                messageID: answer,
                type: "tool",
                tool: "skill",
                callID: "activation",
                state: {
                  status: "completed",
                  input: { name: "loginom-automation" },
                  output: "Loaded skill",
                  title: "Skill",
                  metadata: { activation: { name: "loginom-automation", profile: "loginom-automation", digest } },
                  time: { start: 2, end: 2 },
                },
              },
            ],
          },
          failure === "image"
            ? {
                info: { ...user, id: next, time: { created: 3 } } as SessionV1.User,
                parts: [
                  {
                    id: PartID.ascending(),
                    sessionID,
                    messageID: next,
                    type: "file",
                    mime: "image/png",
                    filename: "chart.png",
                    url: "data:image/png;base64,iVBORw0KGgo=",
                  },
                ],
              }
            : text(next, 3, "Добавь узел"),
        ]
        const asked: unknown[] = []
        const written: unknown[] = []
        const current = "b".repeat(64)
        const { input } = fakes()
        const run = turnLifecycle.acquireRun({
          ...(input as object),
          sessions: {
            getForExecution: () => Effect.succeed({ id: sessionID, directory: "/fixture/project" }),
            updatePart: (part: unknown) =>
              failure === "write" ? Effect.die(Error("DB_WRITE_FAILED")) : Effect.sync(() => (written.push(part), part)),
          },
          agents: { get: () => Effect.succeed({ permission: [] }) },
          skills: {
            require: (name: string) =>
              Effect.succeed({ name, source: "bundled", digest: current, location: "/skills/" + name + "/SKILL.md" }),
          },
          permission: {
            ask: (request: unknown) =>
              Effect.suspend(() => {
                asked.push(request)
                return failure === "permission" ? Effect.fail(Error("permission denied")) : Effect.void
              }),
          },
        } as never)
        const exit = await Effect.runPromiseExit(
          Effect.scoped(
            Effect.gen(function* () {
              const turn = yield* run
              const session = {
                id: sessionID,
                ...(failure === "revert" ? { revert: { messageID: answer } } : {}),
              } as never
              yield* turn.beforeTurn({ session, history })
              yield* turn.beforeTurn({ session, history })
            }),
          ),
        )
        const modes = requests
          .filter((request) => request.method === "scope")
          .map((request) => (request.input as { mode: string }).mode)
        const grant = { name: "loginom-automation", profile: "loginom-automation", digest: current }
        expect(asked).toHaveLength(failure === "revert" ? 0 : 1)
        if (failure === "write") {
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) expect(String(Cause.squash(exit.cause))).toContain("DB_WRITE_FAILED")
          expect(modes).toEqual(["bind", "request", "apply"])
          return
        }
        expect(Exit.isSuccess(exit)).toBe(true)
        if (failure === "image" || failure === "applied") {
          expect(modes).toEqual(["bind", "request", "apply"])
          expect(written).toHaveLength(1)
          const carrier = history[2].parts.find((part) => part.type === "text")
          expect(carrier).toMatchObject(
            failure === "image"
              ? { type: "text", text: "", synthetic: true, ignored: true, messageID: next, metadata: { skill_activation: grant } }
              : { type: "text", text: "Добавь узел", metadata: { skill_activation: grant } },
          )
          expect(history[2].parts).toHaveLength(failure === "image" ? 2 : 1)
          return
        }
        expect(modes).toEqual(failure === "request" ? ["bind", "request"] : failure === "apply" ? ["bind", "request", "apply"] : [])
        expect(written).toEqual([])
        expect(history[2].parts.some((part) => part.type === "text" && part.metadata?.skill_activation)).toBe(false)
      },
    )

  test("the Host lease is released when the run's scope closes, however it ends", async () => {
    for (const end of ["success", "failure"] as const) {
      const requests = connect()
      const { run } = acquire()
      const exit = await Effect.runPromiseExit(
        Effect.scoped(
          Effect.gen(function* () {
            const turn = yield* run
            expect(turn.loginom?.generation).toBe(4)
            if (end === "failure") return yield* Effect.fail("cancelled")
          }),
        ),
      )
      expect(Exit.isFailure(exit)).toBe(end === "failure")
      expect(requests.map((request) => request.method)).toEqual(["acquire", "release"])
      LoginomHost.disconnect()
    }
  })

  test("a refused lease leaves the run without Loginom and says why in the system prompt", async () => {
    connect({ acquire: "refused" })
    const { run } = acquire()
    const turn = await Effect.runPromise(
      Effect.scoped(run.pipe(Effect.map((turn) => ({ loginom: turn.loginom, system: turn.system() })))),
    )
    expect(turn.loginom).toBeUndefined()
    expect(turn.system.join("\n")).toContain("Loginom tools are currently unavailable (acquire:")
  })

  test("without a Host connection the run has no Loginom and no instructions", async () => {
    const { run } = acquire()
    const system = await Effect.runPromise(Effect.scoped(run.pipe(Effect.map((turn) => turn.system()))))
    expect(system).toEqual([])
  })

  test("the first end of turn during browser recovery adds one reminder and continues", async () => {
    const requests = connect()
    const { run, written } = acquire()
    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(run, (turn) => turn.endTurn({ session, history: recoveryHistory(false), lastUser: user })),
      ),
    )
    expect(outcome).toBe("continue")
    expect(written.map((item) => item.kind)).toEqual(["message", "part"])
    expect(requests.some((request) => request.method === "call")).toBe(false)
  })

  test("the second end of turn stops the recovery attempt and exits", async () => {
    const requests = connect()
    const { run, written } = acquire()
    const history = recoveryHistory(true)
    const outcome = await Effect.runPromise(
      Effect.scoped(Effect.flatMap(run, (turn) => turn.endTurn({ session, history, lastUser: user }))),
    )
    expect(outcome).toBe("exit")
    expect(written).toEqual([])
    const call = requests.find((request) => request.method === "call")
    expect(call?.input).toMatchObject({ name: "dock_browser_recovery", args: { action: "stop", operation_id: "op-1" } })
  })

  test("a late recovery reply from the previous task cannot remind or stop the new task", async () => {
    const requests = connect()
    const { run, written } = acquire()
    const [original, late] = recoveryHistory(false)
    const history = [
      original,
      {
        info: { ...user, time: { created: 1 } },
        parts: [{ id: PartID.ascending(), sessionID, messageID: user.id, type: "text" as const, text: "New request" }],
      },
      { ...late, info: { ...late.info, time: { created: 2 } } },
    ]
    const outcome = await Effect.runPromise(
      Effect.scoped(Effect.flatMap(run, (turn) => turn.endTurn({ session, history, lastUser: user }))),
    )
    expect(outcome).toBe("exit")
    expect(written).toEqual([])
    expect(requests.some((request) => request.method === "call")).toBe(false)
  })

  test("replay keeps the current recovery reminder and revert hides the reverted start", async () => {
    const [task, started] = recoveryHistory(false)
    const replay = {
      info: user,
      parts: [
        {
          id: PartID.ascending(),
          sessionID,
          messageID: user.id,
          type: "text" as const,
          text: "recover",
          metadata: { compaction_replay_of: taskMessageID },
        },
      ],
    }
    const history = [task, started, replay]
    const { run, written } = acquire()
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const turn = yield* run
          const reverted = {
            id: sessionID,
            revert: { messageID: started.info.id, partID: started.parts[0].id },
          } as never
          expect(yield* turn.endTurn({ session: reverted, history, lastUser: user })).toBe("exit")
          expect(written).toEqual([])
          expect(yield* turn.endTurn({ session, history, lastUser: user })).toBe("continue")
          expect(written[1].value).toMatchObject({ metadata: { browser_recovery_reminder: "start-call" } })
        }),
      ),
    )
  })

  test("a skill that is not bundled never requests a profile", async () => {
    const requests = connect()
    const { run } = acquire()
    const source = {
      scope: { sessionID, taskMessageID, profile: "default" as const },
      messageID: MessageID.ascending(),
      callID: "c",
    }
    await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(run, (turn) =>
          turn.afterTool(
            { name: "review", description: "", location: "/x", content: "", source: "project" } as Skill.Info,
            source,
          ),
        ),
      ),
    )
    expect(requests.some((request) => request.method === "scope")).toBe(false)
  })

  test("a bundled skill requests its profile and the request is the only effect until the next turn", async () => {
    const requests = connect()
    const { run, written } = acquire()
    const source = {
      scope: { sessionID, taskMessageID, profile: "default" as const },
      messageID: MessageID.ascending(),
      callID: "c",
    }
    await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(run, (turn) =>
          turn.afterTool(
            {
              name: "package-docs",
              description: "",
              location: "/x",
              content: "",
              source: "bundled",
              digest,
            } as Skill.Info,
            source,
          ),
        ),
      ),
    )
    expect(requests.filter((request) => request.method === "scope").map((request) => request.input)).toEqual([
      expect.objectContaining({ mode: "request", scope: { taskMessageID, profile: "package-docs" } }),
    ])
    expect(written).toEqual([])
  })

  test("a bundled skill without a Host lease is denied", async () => {
    const { run } = acquire()
    const source = {
      scope: { sessionID, taskMessageID, profile: "default" as const },
      messageID: MessageID.ascending(),
      callID: "c",
    }
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.flatMap(run, (turn) =>
          turn.afterTool(
            {
              name: "package-docs",
              description: "",
              location: "/x",
              content: "",
              source: "bundled",
              digest,
            } as Skill.Info,
            source,
          ),
        ),
      ),
    )
    expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("LOGINOM_SCOPE_DENIED")
  })
})


test("a dashboard run never acquires a connected Loginom Host or advertises its instructions", async () => {
  await mkdir(DashboardSession.dashboardRoot(), { recursive: true })
  const folder = await mkdtemp(join(DashboardSession.dashboardRoot(), "lease-"))
  try {
    const work = join(folder, "work")
    await mkdir(work)
    const requests = connect()
    const { input } = fakes(work)
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const turn = yield* turnLifecycle.acquireRun(input)
          expect(turn.loginom).toBeUndefined()
          expect(turn.status.failure).toBeUndefined()
          expect(turn.system()).toEqual([])
          expect(yield* turn.endTurn({ session, history: recoveryHistory(false), lastUser: user })).toBe("exit")
        }),
      ),
    )
    expect(requests).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
