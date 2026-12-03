import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { trackedSnapshot } from "./tracked"

// B5.2b: the release candidate workflow. Nothing runs it before CI, so what it calls, what it waits for, the artifact
// names it downloads and the G5 steps are guarded here. Publication is stage G and is not in this file.
const { read } = trackedSnapshot(resolve(import.meta.dir, "../../.."))
const workflow = read(".github/workflows/loginom-release.yml")
const doc: any = (Bun as any).YAML.parse(workflow)
const macWorkflow = read(".github/workflows/loginom-macos.yml")
const macDoc: any = (Bun as any).YAML.parse(macWorkflow)
const stepNames = (job: string): string[] => doc.jobs[job].steps.map((step: any) => step.name ?? step.uses)
const platforms = [
  ["linux", "verify-linux"],
  ["windows", "verify-windows"],
] as const

const macSigningSecrets = [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "LOGINOM_MAC_SIGNING_IDENTITY",
  "APPLE_TEAM_ID",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
]

describe("loginom-release workflow", () => {
  test("runs as a candidate on dispatch and on the migration branch, and as a release on a v* tag", () => {
    expect(Object.keys(doc.on).sort()).toEqual(["push", "workflow_dispatch"])
    expect(doc.on.push.branches).toEqual(["oc2-migration"])
    expect(doc.on.push.tags).toEqual(["v*"])
    expect(doc.on.push.paths).toEqual(
      expect.arrayContaining([".github/workflows/loginom-release.yml", "packages/desktop/scripts/release/**"]),
    )
  })

  test("calls the three platform workflows after planning the version, and none else", () => {
    const calls = Object.entries(doc.jobs).flatMap(([name, job]: [string, any]) => (job.uses ? [[name, job.uses]] : []))
    expect(calls).toEqual([
      ["linux", "./.github/workflows/loginom-linux.yml"],
      ["windows", "./.github/workflows/loginom-windows.yml"],
      ["macos", "./.github/workflows/loginom-macos.yml"],
    ])
    for (const [name] of calls) expect([doc.jobs[name].needs].flat()).toContain("plan")
    expect(doc.jobs.macos.with.version).toBe("${{ needs.plan.outputs.version }}")
    expect(doc.jobs.plan.steps.at(-1).run).toContain('"$GITHUB_REF_NAME" != "v$version"')
  })

  test.each(platforms)("%s is verified on its own platform after its build", (platform, job) => {
    expect(doc.jobs[job].needs).toEqual(["plan", platform])
    const order = [
      "Install Electron",
      "Write the manifest and verify every installer against it",
      "G5, resources are complete and the check is red without a file",
      "G5 mutation, an undamaged copy turns the control red",
    ]
    const at = order.map((name) => stepNames(job).indexOf(name))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((left, right) => left - right))
    const steps = doc.jobs[job].steps.map((step: any) => step.run ?? "").join("\n")
    expect(steps).toContain(`candidate.ts prepare --platform ${platform}`)
    expect(steps).toContain(`candidate.ts g5 --platform ${platform}`)
    expect(steps).toContain("--undamaged")
  })

  test("downloads the artifacts the platform workflows upload", () => {
    const upload = (file: string) => read(`.github/workflows/${file}`)
    expect(upload("loginom-linux.yml")).toContain("name: loginom-linux-x64-desktop")
    expect(upload("loginom-linux.yml")).toContain("name: loginom-linux-x64-cli")
    expect(workflow).toContain("pattern: loginom-linux-x64-*")
    expect(upload("loginom-windows.yml")).toContain("name: loginom-windows-unsigned-${{ github.run_id }}")
    expect(workflow).toContain("name: loginom-windows-unsigned-${{ github.run_id }}")
    expect(upload("loginom-macos.yml")).toContain("name: loginom-macos15-arm64-${{ github.run_number }}")
    expect(workflow).toContain("name: loginom-macos15-arm64-${{ github.run_number }}")
  })

  test.each(platforms)("%s installs the client's locked dependencies before the manifest is written", (_, job) => {
    const names = stepNames(job)
    expect(names.indexOf("Install locked client dependencies")).toBeGreaterThan(-1)
    expect(names.indexOf("Install locked client dependencies")).toBeLessThan(
      names.indexOf("Write the manifest and verify every installer against it"),
    )
  })

  test("macOS finalizes and verifies its installers before uploading the candidate", () => {
    const job = macDoc.jobs.macos
    expect(job["runs-on"]).toMatch(/^macos-/)
    const steps = job.steps as { name?: string; uses?: string; run?: string; with?: { name?: string } }[]
    const inputs = steps.findIndex((step) => step.uses === "./.github/actions/setup-loginom-inputs")
    const pack = steps.findIndex((step) => step.run?.includes("bun run --cwd packages/desktop pack"))
    const g5 = steps.findIndex((step) => step.run?.includes("candidate.ts g5 --platform macos"))
    const upload = steps.findIndex((step) => step.uses?.startsWith("actions/upload-artifact@"))
    expect(inputs).toBeGreaterThanOrEqual(0)
    expect(pack).toBeGreaterThan(inputs)
    expect(g5).toBeGreaterThan(pack)
    expect(upload).toBeGreaterThan(g5)
    expect(steps[pack].run?.indexOf("candidate.ts prepare --platform macos")).toBeGreaterThan(
      steps[pack].run?.indexOf("bun run --cwd packages/desktop pack") ?? -1,
    )
    expect(steps[g5].run).toContain("--undamaged")
    expect(doc.jobs.collect.steps.some((step: any) => step.with?.name === steps[upload].with?.name)).toBe(true)
  })

  test("macOS is built once per branch push: the release run calls it, it has no push trigger", () => {
    expect(Object.keys(macDoc.on)).not.toContain("push")
  })

  test("only release tag pushes pass macOS signing secrets to the reusable workflow", () => {
    const tag = "github.repository == 'gooddaytoday/loginom-ai-agent' && github.event_name == 'push' && github.ref_type == 'tag'"
    expect(doc.jobs.macos.secrets).toEqual(
      Object.fromEntries(macSigningSecrets.map((name) => [name, "\${{ " + tag + " && secrets." + name + " || '' }}"])),
    )
    expect(macDoc.on.workflow_call.secrets).toEqual(Object.fromEntries(macSigningSecrets.map((name) => [name, { required: true }])))
  })

  test("builds macOS Desktop without signing credentials", () => {
    const job = macDoc.jobs.macos
    const build = job.steps.find((step: { name?: string }) => step.name === "Build Desktop")
    for (const env of [job.env ?? {}, build.env ?? {}]) {
      for (const name of macSigningSecrets) {
        expect(env).not.toHaveProperty(name)
        expect(JSON.stringify(env)).not.toContain("secrets." + name)
      }
    }
    expect(build.run).toMatch(/^unset CSC_LINK\s*\n\s*bun run --cwd packages\/desktop build$/m)
  })

  test("the Linux job also runs cli-resources.test.ts", () => {
    expect(workflow).toContain("bun test --timeout 60000 test/cli-resources.test.ts")
  })

  test("SHA256SUMS.txt is written only after all three platforms are verified", () => {
    expect(doc.jobs.collect.needs).toEqual(["verify-linux", "verify-windows", "macos"])
    expect(workflow).toContain("scripts/release/sums.ts")
    expect(doc.jobs.collect.steps.map((step: any) => step.with?.pattern).filter(Boolean)).toEqual(["loginom-release-*"])
  })

  test("signs only verified tag builds in the release environment", () => {
    const { ["sign-wsl"]: signing, macos: _macos, ...candidate } = doc.jobs
    expect(JSON.stringify(candidate)).not.toContain("secrets.")
    expect(signing.needs).toEqual(["plan", "collect"])
    expect(signing.if).toBe(
      "github.repository == 'gooddaytoday/loginom-ai-agent' && github.event_name == 'push' && github.ref_type == 'tag'",
    )
    expect(signing.environment).toBe("release")
    const [download, sign, sums, upload] = signing.steps.slice(-4)
    expect(download.with.name).toBe("loginom-candidate-${{ github.sha }}")
    expect(sign.env.LOGINOM_UPDATES_SIGNING_KEY).toBe("${{ secrets.LOGINOM_UPDATES_SIGNING_KEY }}")
    expect(sign.run).toContain("script/update-feed.ts sign-wsl")
    expect(sums.run).toContain("scripts/release/sums.ts")
    expect(upload.with.name).toBe("loginom-signed-${{ github.sha }}")
  })

  test("publishes nothing", () => {
    expect(doc.permissions).toEqual({ contents: "read" })
    expect(workflow).not.toMatch(/gh release|contents: write|draft|gh-release/)
  })
})
