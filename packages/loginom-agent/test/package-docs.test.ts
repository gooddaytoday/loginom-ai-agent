import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { copyProductSkillsFixture } from "../../loginom-host/test/fixtures/product-skills"
import { packageDocs } from "../src/package-docs"

const fixtures = join(import.meta.dir, "../../loginom-host/test/fixtures/package-docs")

test.each([
  ["win32", "bin/node.exe", "bin/node"],
  ["linux", "bin/node", "bin/node.exe"],
])(
  "package_docs_run verifies the bundled Node and extracts the package on %s",
  async (platform, node, otherNode) => {
    const pinnedNode = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!pinnedNode) throw Error("LOGINOM_AI_AGENT_TEST_NODE_REQUIRED")
    const directory = await realpath(await mkdtemp(join(tmpdir(), "loginom-agent-package-docs-")))
    const resources = join(directory, "resources")
    const executable = join(resources, node)
    const lgp = join(directory, "demo.lgp")
    try {
      const files = await copyProductSkillsFixture(resources)
      await mkdir(dirname(executable))
      await copyFile(pinnedNode, executable, constants.COPYFILE_FICLONE)
      await copyFile(join(fixtures, "demo.lgp"), lgp)
      const sha256 = createHash("sha256")
        .update(await readFile(executable))
        .digest("hex")
      files.push({ path: node, sha256 })
      const writeManifest = (node: string) =>
        writeFile(join(resources, "resource-manifest.json"), JSON.stringify({ protocol: 1, node, files }))

      const tool = packageDocs(
        {
          ask: async () => {},
          authorize: async () => ({ sourcePath: lgp, canonicalPath: lgp, verifyAttachment: async () => [] }),
        },
        directory,
        resources,
      )
      const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")
      if (!platformDescriptor) throw Error("Missing process.platform property")
      const extract = async () => {
        Object.defineProperty(process, "platform", { value: platform })
        try {
          return await tool.execute(
            { operation: "extract", lgp },
            {
              sessionID: Session.ID.create(),
              agent: Agent.ID.make("build"),
              messageID: SessionMessage.ID.create(),
              id: Tool.CallID.make(`call_${crypto.randomUUID()}`),
              signal: new AbortController().signal,
              progress: async () => {},
            },
          )
        } finally {
          Object.defineProperty(process, "platform", platformDescriptor)
        }
      }

      await writeManifest(node)
      // A native Windows process needs the .exe name. POSIX can execute either filename.
      if (platform === "win32" || process.platform !== "win32") {
        const { content } = await extract()
        if (typeof content !== "string") throw Error("Expected package documentation paths")
        const { structure } = JSON.parse(content)
        expect(await Bun.file(structure).json()).toEqual(await Bun.file(join(fixtures, "structure.json")).json())
      }

      await link(executable, join(resources, otherNode))
      files.push({ path: otherNode, sha256 })
      await writeManifest(otherNode)
      await expect(extract()).rejects.toThrow(`Expected "${node}"`)

      await writeManifest(node)
      const outside = join(directory, "outside")
      const bin = join(resources, "bin")
      await rename(bin, outside)
      await symlink(outside, bin, "junction")
      await expect(extract()).rejects.toThrow("PACKAGE_DOCS_RESOURCES_INVALID")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
  20_000,
)
