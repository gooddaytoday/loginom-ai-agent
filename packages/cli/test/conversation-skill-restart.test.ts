import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ConversationSkillRpc } from "@loginom-ai-agent/loginom-agent/conversation-skill"
import { OpenCode } from "@opencode/client/promise"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { isolatedEnv } from "./fixture/environment"

const authorization = `Basic ${btoa("loginom-ai-agent:skill-restart-test")}`
const readOwner = Schema.decodeUnknownSync(Schema.Struct({ pid: Schema.Int, service: Schema.Boolean }))
const rpcLoading = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

// Only the POSIX runner exposes SIGKILL as exit 137.
test.skipIf(process.platform === "win32")(
  "foreground serve removes abandoned draft forks when it retakes the CLI profile",
  async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loginom-skill-restart-")))
    const profile = path.join(root, "profile")
    const ownerFile = path.join(profile, ".writer", "owner")
    const children: Bun.Subprocess[] = []
    await fs.mkdir(path.join(root, "run"), { mode: 0o700 })
    const env = isolatedEnv(root, {
      LOGINOM_AI_AGENT_CLI_PROFILE: profile,
      LOGINOM_AI_AGENT_RESOURCES: undefined,
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
      LOGINOM_AI_AGENT_DISABLE_FFF: "1",
      LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1",
      LOGINOM_AI_AGENT_PASSWORD: "skill-restart-test",
      LOGINOM_AI_AGENT_SERVER_USERNAME: "loginom-ai-agent",
      XDG_RUNTIME_DIR: path.join(root, "run"),
    })
    const launch = () => {
      const child = Bun.spawn(
        [process.execPath, path.join(import.meta.dir, "../src/loginom-cli.ts"), "serve", "--port", "0"],
        {
          env,
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      children.push(child)

      return child
    }
    const start = async () => {
      const child = launch()
      const origin = await listening(child)
      expect(readOwner(await Bun.file(ownerFile).json())).toEqual({ pid: child.pid, service: false })

      return { child, origin, api: OpenCode.make({ baseUrl: origin, headers: { authorization } }) }
    }

    try {
      const first = await start()
      const source = await first.api.session.create({
        location: { directory: root },
        model: { providerID: "test", id: "gate" },
      })
      // Give the source a durable message without invoking a model.
      await first.api.session.switchAgent({ sessionID: source.id, agent: "plan" })
      const before = (await first.api.message.list({ sessionID: source.id })).data
      expect(before).toMatchObject([{ type: "agent-switched" }])
      const { sessionID: copy } = await retry(
        () => first.api.rpc(ConversationSkillRpc).fork({ sessionID: source.id }, { location: source.location }),
        { attempts: 20, delay: 50, maxDelay: 500, retryIf: rpcLoading },
      )
      const ordinary = await first.api.session.fork({ sessionID: source.id })
      await first.api.session.update({ sessionID: ordinary.id, archived: true })
      const ordinaryBefore = (await first.api.message.list({ sessionID: ordinary.id })).data

      const contender = launch()
      const [exit, stderr] = await Promise.all([contender.exited, new Response(contender.stderr).text()])
      expect(exit).toBe(3)
      expect(stderr).toContain("PROFILE_BUSY")
      expect((await first.api.session.get({ sessionID: copy })).id).toBe(copy)

      first.child.kill("SIGKILL")
      expect(await first.child.exited).toBe(137)

      const second = await start()
      const response = await fetch(new URL(`/api/session/${copy}`, second.origin), {
        headers: { authorization },
        signal: AbortSignal.timeout(10_000),
      })
      await response.body?.cancel()
      expect(response.status).toBe(404)
      expect((await second.api.session.get({ sessionID: ordinary.id })).time.archived).toBeDefined()
      expect((await second.api.message.list({ sessionID: source.id })).data).toEqual(before)
      expect((await second.api.message.list({ sessionID: ordinary.id })).data).toEqual(ordinaryBefore)
    } finally {
      for (const child of children) if (child.exitCode === null) child.kill()
      await Promise.all(children.map((child) => child.exited))
      await fs.rm(root, { force: true, recursive: true })
    }
  },
  90_000,
)

async function listening(child: Bun.Subprocess<"ignore", "pipe", "pipe">) {
  const decoder = new TextDecoder()
  const stderr = new Response(child.stderr).text()
  const timer = setTimeout(() => child.kill(), 30_000)
  let output = ""

  try {
    for await (const chunk of child.stdout) {
      output += decoder.decode(chunk, { stream: true })
      const origin = /server listening on (http:\/\/\S+)/.exec(output)?.[1]
      if (origin) return origin
    }
    throw new Error(`serve did not start: ${await stderr}`)
  } finally {
    clearTimeout(timer)
  }
}
