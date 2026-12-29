import { afterAll, expect } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { productSkillsDirectory } from "@loginom-ai-agent/product/skills"
import { Agent } from "../../src/agent/agent"
import { Command } from "../../src/command"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { MCP } from "../../src/mcp"
import { Skill } from "../../src/skill"
import { Permission } from "../../src/permission"
import { SessionID, MessageID } from "../../src/session/schema"
import { SkillTool } from "../../src/tool/skill"
import type { Tool } from "../../src/tool/tool"
import { Truncate } from "../../src/tool/truncate"
import { resourceInventory } from "../../../loginom-runtime/src/resource-inventory.mjs"
import { provideTmpdirInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const resources = await mkdtemp(join(tmpdir(), "loginom-basedir-"))
await cp(productSkillsDirectory, join(resources, "skills"), { recursive: true })
const builder = Bun.spawn(
  [
    process.execPath,
    join(import.meta.dir, "../../../loginom-host/script/build-package-docs.ts"),
    join(resources, "skills/package-docs/scripts"),
  ],
  { stdout: "pipe", stderr: "pipe" },
)
expect(await builder.exited).toBe(0)
await Bun.write(
  join(resources, "resource-manifest.json"),
  JSON.stringify({ protocol: 1, files: await resourceInventory(resources) }),
)
afterAll(() => rm(resources, { recursive: true, force: true }))

const it = testEffect(
  Layer.mergeAll(
    LayerNode.compile(
      LayerNode.group([Command.node, Skill.node, EventV2Bridge.node, MCP.node, Global.node, Truncate.node, Agent.node, FSUtil.node]),
      [[RuntimeFlags.node, RuntimeFlags.layer({ loginomResources: resources })]],
    ),
    LayerNode.compile(CrossSpawnSpawner.node),
    testInstanceStoreLayer,
  ),
)

it.live("SkillTool, --command, and agent external_directory allow reading references under Base directory", () =>
  provideTmpdirInstance(() =>
    Effect.gen(function* () {
      const skillDir = join(resources, "skills/loginom-automation")
      const info = yield* SkillTool
      const tool = yield* info.init()
      const context: Tool.Context = {
        sessionID: SessionID.make("ses_basedir"),
        messageID: MessageID.make("msg_basedir"),
        agent: "build",
        abort: AbortSignal.any([]),
        messages: [],
        metadata: () => Effect.void,
        ask: () => Effect.void,
      }
      // 1. tool/skill.ts path: Base directory + sampled file list (<=10)
      const loaded = yield* tool.execute({ name: "loginom-automation" }, context)
      expect(loaded.output).toContain(`Base directory for this skill: ${skillDir}`)
      expect(loaded.output).toContain("Note: file list is sampled.")
      expect(loaded.output.match(/<file>/g)?.length).toBeLessThanOrEqual(10)

      // 2. command/index.ts --command path: Base directory without sampled file list
      const commands = yield* Command.Service
      const cmd = yield* commands.get("loginom-automation")
      expect(cmd?.source).toBe("skill")
      const template = yield* Effect.promise(() => Promise.resolve(cmd?.template ?? ""))
      expect(template).toContain(`Base directory for this skill: ${skillDir}`)
      expect(template).not.toContain("<skill_files>")

      // 3. agent/agent.ts whitelist permits reading index-*.md and leaf refs under Base directory
      const agents = yield* Agent.Service
      const build = yield* agents.get("build")
      expect(build).toBeDefined()
      const indexTarget = join(skillDir, "references/studio/index-connections-db.md")
      const leafTarget = join(skillDir, "references/studio/connections-sqlite-manage.md")
      expect(Permission.evaluate("external_directory", indexTarget, build!.permission).action).toBe("allow")
      expect(Permission.evaluate("external_directory", leafTarget, build!.permission).action).toBe("allow")
    }).pipe(
      Effect.provide(
        Layer.mock(Ripgrep.Service, {
          find: () => Effect.die(Error("External ripgrep must not be required for bundled skill")),
        }),
      ),
    ),
  ),
)
