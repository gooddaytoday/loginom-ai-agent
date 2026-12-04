import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { trackedSnapshot } from "./tracked"

// B5.2b: the release candidate workflow. Nothing runs it before CI, so what it calls, what it waits for, the artifact
// names it downloads, G5 steps and the acceptance mirror are guarded here.
const { read } = trackedSnapshot(resolve(import.meta.dir, "../../.."))
const workflow = read(".github/workflows/loginom-release.yml")
const doc: any = (Bun as any).YAML.parse(workflow)
const macWorkflow = read(".github/workflows/loginom-macos.yml")
const macDoc: any = (Bun as any).YAML.parse(macWorkflow)
const stepNames = (job: string): string[] => doc.jobs[job].steps.map((step: any) => step.name ?? step.uses)
const tagPush = "github.event_name == 'push' && github.ref_type == 'tag'"
const releaseTag = "github.repository == 'gooddaytoday/loginom-ai-agent' && " + tagPush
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
    expect(doc.on.workflow_dispatch.inputs.channel).toMatchObject({
      type: "choice",
      options: ["dev", "beta"],
      default: "dev",
    })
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
    for (const [name] of calls) {
      expect([doc.jobs[name].needs].flat()).toContain("plan")
      expect(doc.jobs[name].with.version).toBe("${{ needs.plan.outputs.version }}")
      expect(doc.jobs[name].with.channel).toBe("${{ needs.plan.outputs.channel }}")
    }
  })

  test.skipIf(process.platform === "win32")("the plan reserves prod for a tag push", async () => {
    const directory = await mkdtemp(join(tmpdir(), "loginom-release-channel-"))
    try {
      const step = doc.jobs.plan.steps.find((step: { id?: string }) => step.id === "channel")
      expect(doc.jobs.plan.outputs.channel).toBe("${{ steps.channel.outputs.channel }}")
      expect(step.env.REQUESTED_CHANNEL).toBe("${{ inputs.channel }}")

      const cases = [
        ["workflow_dispatch", "branch", "prod", null],
        ["workflow_dispatch", "tag", "prod", null],
        ["workflow_dispatch", "branch", "dev", "dev"],
        ["workflow_dispatch", "branch", "beta", "beta"],
        ["workflow_dispatch", "tag", "dev", "dev"],
        ["workflow_dispatch", "tag", "beta", "beta"],
        ["workflow_dispatch", "branch", "", "dev"],
        ["push", "branch", "", "dev"],
        ["push", "tag", "", "prod"],
      ] satisfies [event: string, ref: string, requested: string, channel: string | null][]
      for (const [event, ref, requested, channel] of cases) {
        const output = join(directory, `${event}-${ref}-${requested}`)
        const result = Bun.spawnSync(["bash", "-e", "-c", step.run], {
          env: {
            ...process.env,
            GITHUB_EVENT_NAME: event,
            GITHUB_REF_TYPE: ref,
            GITHUB_OUTPUT: output,
            REQUESTED_CHANNEL: requested,
          },
        })
        if (channel === null) {
          expect(result.exitCode).toBe(1)
          expect(result.stdout.toString()).toContain("The prod channel requires pushing a release tag")
          expect(await Bun.file(output).exists()).toBe(false)
        } else {
          expect(result.exitCode).toBe(0)
          expect(await Bun.file(output).text()).toBe(`channel=${channel}\n`)
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test.skipIf(process.platform === "win32")("Windows and macOS allow only dev or beta in manual candidates", () => {
    const windows: typeof doc = Bun.YAML.parse(read(".github/workflows/loginom-windows.yml"))
    const cases = [
      ["workflow_dispatch", "branch", "prod", 1],
      ["workflow_dispatch", "tag", "prod", 1],
      ["workflow_dispatch", "branch", "latest", 1],
      ["workflow_dispatch", "branch", "dev", 0],
      ["workflow_dispatch", "branch", "beta", 0],
      ["workflow_dispatch", "tag", "dev", 0],
      ["workflow_dispatch", "tag", "beta", 0],
      ["workflow_dispatch", "branch", "", 0],
      ["push", "tag", "prod", 0],
    ] satisfies [event: string, ref: string, requested: string, exitCode: number][]

    for (const { platform, builder, job } of [
      { platform: "Windows", builder: windows, job: windows.jobs["build-package-test"] },
      { platform: "macOS", builder: macDoc, job: macDoc.jobs.macos },
    ]) {
      const input = builder.on.workflow_dispatch.inputs.channel
      expect(input).toMatchObject({ type: "choice", options: ["dev", "beta"], default: "dev" })
      expect(builder.on.workflow_call.inputs.channel).toMatchObject({ type: "string", default: "dev" })
      expect(job.env.LOGINOM_AI_AGENT_CHANNEL).toBe("${{ inputs.channel || 'dev' }}")
      const guard = job.steps[0]
      expect(guard).toMatchObject({ name: "Validate the manual candidate channel", shell: "bash" })
      expect(guard.if).toBeUndefined()
      for (const [event, ref, requested, exitCode] of cases) {
        const result = Bun.spawnSync(["bash", "-e", "-c", guard.run], {
          env: {
            ...process.env,
            GITHUB_EVENT_NAME: event,
            GITHUB_REF_TYPE: ref,
            LOGINOM_AI_AGENT_CHANNEL: requested || input.default,
          },
        })
        expect(result.exitCode, `${platform} ${event} ${ref} ${requested}`).toBe(exitCode)
        if (exitCode === 1) expect(result.stdout.toString()).toContain("Manual candidates require the dev or beta channel")
      }
    }
  })

  test("Windows dispatch exposes only the candidate and dev CON-08 fixture builds", () => {
    const windows: typeof doc = Bun.YAML.parse(read(".github/workflows/loginom-windows.yml"))
    expect(Object.keys(windows.on.workflow_dispatch.inputs).sort()).toEqual(["channel", "con08-fixture", "version"])
    expect(windows.jobs["updater-fixtures"]).toBeUndefined()
    expect(windows.jobs["updater-mirror-linux"]).toBeUndefined()
    const fixture = windows.jobs["con08-fixture"].steps.find(
      (step: { name?: string }) => step.name === "Build and verify the isolated CON-08 installer",
    )
    expect(fixture.run).toContain("-Channel dev")
  })

  test.skipIf(process.platform === "win32")("the tag plan emits only the version that matches the locked manifests", async () => {
    const root = resolve(import.meta.dir, "../../..")
    const version = JSON.parse(read("packages/desktop/package.json")).version
    const directory = await mkdtemp(join(tmpdir(), "loginom-release-plan-"))
    try {
      const step = doc.jobs.plan.steps.find((step: { id?: string }) => step.id === "version").run
      const output = join(directory, "output")
      const plan = (tag: string) =>
        Bun.spawnSync(["bash", "-e", "-c", step], {
          cwd: root,
          env: { ...process.env, GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: tag, GITHUB_OUTPUT: output },
        })
      expect(plan("v0.0.0").exitCode).not.toBe(0)
      expect(await Bun.file(output).exists()).toBe(false)
      expect(plan(`v${version}`).exitCode).toBe(0)
      expect(await Bun.file(output).text()).toBe(`version=${version}\n`)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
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
    expect(upload("loginom-windows.yml")).toContain("name: loginom-windows-${{ github.run_id }}")
    expect(workflow).toContain("name: loginom-windows-${{ github.run_id }}")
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
    const names = [
      "CSC_LINK",
      "CSC_KEY_PASSWORD",
      "LOGINOM_MAC_SIGNING_IDENTITY",
      "APPLE_TEAM_ID",
      "APPLE_ID",
      "APPLE_APP_SPECIFIC_PASSWORD",
    ]
    const pack = macDoc.jobs.macos.steps.find((step: { name?: string }) => step.name === "Pack, finalize and verify both macOS installers")
    for (const name of names) {
      expect(doc.jobs.macos.secrets[name]).toBe("${{ " + releaseTag + " && secrets." + name + " || '' }}")
      expect(macDoc.on.workflow_call.secrets[name]).toEqual({ required: true })
      expect(pack.env[name]).toBe("${{ github.repository == 'gooddaytoday/loginom-ai-agent' && env.LOGINOM_AI_AGENT_UPDATE_FEED != '' && secrets." + name + " || '' }}")
    }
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
    expect(doc.jobs.collect.needs).toEqual(["verify-linux", "verify-windows", "macos", "verify-macos-cli"])
    const cli = doc.jobs["verify-macos-cli"]
    expect(cli.needs).toBe("macos")
    expect(cli.environment).toBeUndefined()
    const g12 = cli.steps.find((step: { run?: string }) => step.run?.includes("candidate.ts g12 --platform macos"))
    expect(g12?.run).toContain('--downloads "$RUNNER_TEMP/macos"')
    expect(workflow).toContain("scripts/release/sums.ts")
    expect(doc.jobs.collect.steps.map((step: any) => step.with?.pattern).filter(Boolean)).toEqual(["loginom-release-*"])
  })

  test.skipIf(process.platform === "win32")("a tagged plan requires GitHub and S3 and exports the mirror URL", async () => {
    const root = resolve(import.meta.dir, "../../..")
    const directory = await mkdtemp(join(tmpdir(), "loginom-release-feed-"))
    try {
      const step = doc.jobs.plan.steps.find((step: { id?: string }) => step.id === "release-config")
      expect(step.if).toBe(releaseTag)
      expect(doc.jobs.plan.environment).toBe("${{ " + tagPush + " && 'release' || '' }}")
      const output = join(directory, "output")
      const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root }).stdout.toString().trim()
      const run = (overrides: NodeJS.ProcessEnv = {}) =>
        Bun.spawnSync(["bash", "-e", "-c", step.run], {
          cwd: root,
          env: {
            ...process.env,
            GITHUB_REF_TYPE: "tag",
            GITHUB_REF_NAME: "v" + JSON.parse(read("packages/desktop/package.json")).version,
            GITHUB_OUTPUT: output,
            LOGINOM_UPDATES_VERIFIED_SHA: head,
            LOGINOM_UPDATES_FEEDS_OFF: "",
            LOGINOM_AI_AGENT_UPDATE_FEED: "",
            LOGINOM_AI_AGENT_UPDATE_GITHUB_API: "https://api.example.test/releases",
            LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD: "https://downloads.example.test/releases",
            LOGINOM_UPDATES_S3_ENDPOINT: "https://s3.example.test",
            LOGINOM_UPDATES_S3_REGION: "ru-central-1",
            LOGINOM_UPDATES_S3_BUCKET: "updates-test",
            LOGINOM_UPDATES_S3_READ_ACCESS_KEY: "tenant:fixture",
            LOGINOM_UPDATES_S3_READ_SECRET_KEY: "fixture",
            ...overrides,
          },
        })
      for (const overrides of [
        { LOGINOM_AI_AGENT_UPDATE_GITHUB_API: "" },
        { LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD: "" },
        { LOGINOM_UPDATES_S3_BUCKET: "" },
        { LOGINOM_UPDATES_S3_READ_SECRET_KEY: "" },
        { LOGINOM_UPDATES_S3_READ_ACCESS_KEY: "", LOGINOM_UPDATES_S3_READ_SECRET_KEY: "" },
        { LOGINOM_UPDATES_FEEDS_OFF: "true" },
        { LOGINOM_UPDATES_VERIFIED_SHA: "" },
      ]) {
        expect(run(overrides).exitCode).toBe(1)
        expect(await Bun.file(output).exists()).toBe(false)
      }
      expect(run().exitCode).toBe(0)
      expect(await Bun.file(output).text()).toBe("enabled=true\nfeed=https://updates-test.s3.example.test/\n")
      await rm(output)
      expect(run({ LOGINOM_AI_AGENT_UPDATE_FEED: "https://mirror.example.test/update/" }).exitCode).toBe(0)
      expect(await Bun.file(output).text()).toBe("enabled=true\nfeed=https://mirror.example.test/update/\n")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test.each(platforms)("%s provisions the feed and S3 read keys only for an approved tag push", (platform) => {
    expect(doc.jobs.plan.outputs.feed).toBe("${{ steps.release-config.outputs.feed }}")
    const config = doc.jobs.plan.steps.find((step: { id?: string }) => step.id === "release-config").env
    const call = doc.jobs[platform]
    expect(call.with.feed).toBe("${{ needs.plan.outputs.feed }}")
    const keys = {
      LOGINOM_UPDATES_S3_READ_ACCESS_KEY: "LOGINOM_RELEASE_UPDATES_S3_READ_ACCESS_KEY",
      LOGINOM_UPDATES_S3_READ_SECRET_KEY: "LOGINOM_RELEASE_UPDATES_S3_READ_SECRET_KEY",
    }
    expect(Object.keys(call.secrets).filter((key) => key.startsWith("LOGINOM_RELEASE_UPDATES_")).sort()).toEqual(Object.values(keys))
    for (const secret of Object.values(keys)) {
      expect(call.secrets[secret]).toBe("${{ needs.plan.outputs.feed != '' && secrets." + secret + " || '' }}")
    }
    const builder = Bun.YAML.parse(read(`.github/workflows/loginom-${platform}.yml`)) as typeof doc
    const build = builder.jobs[platform === "windows" ? "build-package-test" : platform]
    expect(build.environment).toBe("${{ " + tagPush + " && inputs.feed && 'release' || '' }}")
    expect(build.env.LOGINOM_AI_AGENT_UPDATE_FEED).toBe("${{ " + tagPush + " && inputs.feed || '' }}")
    expect(config.LOGINOM_AI_AGENT_UPDATE_FEED).toBe("${{ vars.LOGINOM_RELEASE_UPDATE_FEED }}")
    const desktopStep = {
      linux: "Build Desktop",
      windows: "Build Desktop and CLI from a clean checkout",
      macos: "Build Desktop",
    }[platform]
    const variables = {
      LOGINOM_AI_AGENT_UPDATE_GITHUB_API: "vars.LOGINOM_RELEASE_UPDATE_GITHUB_API",
      LOGINOM_AI_AGENT_UPDATE_GITHUB_DOWNLOAD: "vars.LOGINOM_RELEASE_UPDATE_GITHUB_DOWNLOAD",
      LOGINOM_UPDATES_S3_ENDPOINT: "vars.LOGINOM_RELEASE_UPDATES_S3_ENDPOINT",
      LOGINOM_UPDATES_S3_REGION: "vars.LOGINOM_RELEASE_UPDATES_S3_REGION",
      LOGINOM_UPDATES_S3_BUCKET: "vars.LOGINOM_RELEASE_UPDATES_S3_BUCKET",
      LOGINOM_UPDATES_S3_READ_ACCESS_KEY: "secrets." + keys.LOGINOM_UPDATES_S3_READ_ACCESS_KEY,
      LOGINOM_UPDATES_S3_READ_SECRET_KEY: "secrets." + keys.LOGINOM_UPDATES_S3_READ_SECRET_KEY,
    }
    for (const [key, source] of Object.entries(variables)) {
      expect(config[key]).toBe("${{ " + source + " }}")
      expect(build.env[key]).toBeUndefined()
      const recipients = build.steps.filter((step: { env?: NodeJS.ProcessEnv }) => step.env?.[key])
      expect(recipients.map((step: { name: string }) => step.name)).toEqual([desktopStep])
      expect(recipients[0].env[key]).toBe("${{ env.LOGINOM_AI_AGENT_UPDATE_FEED != '' && " + source + " || '' }}")
    }
  })

  test("only tagged Windows builds and their policy check receive Azure signing credentials", () => {
    const windows = Bun.YAML.parse(read(".github/workflows/loginom-windows.yml")) as typeof doc
    const names = [
      "AZURE_TRUSTED_SIGNING_ENDPOINT",
      "AZURE_TRUSTED_SIGNING_ACCOUNT_NAME",
      "AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE",
      "AZURE_CLIENT_ID",
      "AZURE_TENANT_ID",
      "AZURE_CLIENT_SECRET",
    ]
    const tag = "github.repository == 'gooddaytoday/loginom-ai-agent' && github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')"
    const call = doc.jobs.windows
    const declarations = windows.on.workflow_call.secrets
    const build = windows.jobs["build-package-test"]
    const buildStep = build.steps.find((step: { name?: string }) => step.name === "Build Desktop and CLI from a clean checkout")
    const verify = doc.jobs["verify-windows"]
    const check = verify.steps.find((step: { name?: string }) => step.name === "Check the configured Windows signing policy")
    expect(Object.keys(call.secrets).filter((name) => name.startsWith("AZURE_")).sort()).toEqual([...names].sort())
    expect(build.env.LOGINOM_WINDOWS_RELEASE).toBe("${{ " + tag + " && inputs.feed != '' }}")
    expect(verify.environment).toBe("${{ " + tag + " && 'release' || 'windows-candidate' }}")
    expect(check.if).toBe(tag)
    expect(check.run).toContain('windows-signing.ts --verify "$INPUT/windows-signing.json"')
    expect(stepNames("verify-windows").indexOf(check.name)).toBeLessThan(
      stepNames("verify-windows").indexOf("Write the manifest and verify every installer against it"),
    )
    for (const name of names) {
      expect(call.secrets[name]).toBe("${{ " + tag + " && secrets." + name + " || '' }}")
      expect(declarations[name]).toEqual({ required: true })
      expect(buildStep.env[name]).toBe("${{ env.LOGINOM_WINDOWS_RELEASE == 'true' && secrets." + name + " || '' }}")
      expect(check.env[name]).toBe("${{ secrets." + name + " }}")
    }
  })

  test("signs verified tagged kits in the release environment after all platforms", () => {
    const { ["sign-feed"]: signing, ...candidate } = doc.jobs
    expect(JSON.stringify(candidate)).not.toContain("secrets.LOGINOM_UPDATES_SIGNING_KEY")
    expect(signing.needs).toEqual(["plan", "collect"])
    expect(signing.if).toBe("github.repository == 'gooddaytoday/loginom-ai-agent' && " + tagPush)
    expect(signing.environment).toBe("release")
    const [download, sign, sums, upload] = signing.steps.slice(-4)
    expect(download.with.name).toBe("loginom-candidate-${{ github.sha }}")
    expect(sign.env.LOGINOM_UPDATES_SIGNING_KEY).toBe("${{ secrets.LOGINOM_UPDATES_SIGNING_KEY }}")
    expect(sign.run).toContain("script/update-feed.ts sign-release")
    expect(sign.run).toContain("--min-supported 0.4.4")
    expect(sums.run).toContain("--signed")
    expect(upload.with.name).toBe("loginom-signed-${{ github.sha }}")
  })

  test("acceptance mirroring requires a v0.5.0 push and downloads its signed kit", () => {
    const tag =
      "github.repository == 'gooddaytoday/loginom-ai-agent' && github.event_name == 'push' && github.ref == 'refs/tags/v0.5.0'"
    const job = doc.jobs["acceptance-mirror"]
    expect(job.needs).toEqual(["plan", "sign-feed"])
    expect(job.environment).toBe("release-acceptance")
    expect(job.if).toBe(`${tag} && needs.plan.outputs.acceptance == 'true'`)
    expect(doc.jobs.plan.outputs.acceptance).toBe("${{ steps.acceptance.outputs.enabled }}")
    const protection = doc.jobs.plan.steps.find((step: { id?: string }) => step.id === "acceptance")
    expect(protection.if).toBe(tag)
    const download = job.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/download-artifact@"))
    expect(download.with).toEqual({ name: "loginom-signed-${{ github.sha }}", path: "${{ runner.temp }}/signed" })
    const mirror = job.steps.find((step: { run?: string }) => step.run)
    expect(mirror.env.LOGINOM_UPDATES_S3_ACCESS_KEY).toBe("${{ secrets.LOGINOM_ACCEPTANCE_S3_ACCESS_KEY }}")
    expect(mirror.env.LOGINOM_UPDATES_S3_SECRET_KEY).toBe("${{ secrets.LOGINOM_ACCEPTANCE_S3_SECRET_KEY }}")
    expect(JSON.stringify(job)).not.toContain("secrets.LOGINOM_UPDATES_")
  })

  test.skipIf(process.platform === "win32" || !Bun.which("jq"))("the plan requires independent approval and the sole acceptance tag", async () => {
    const directory = await mkdtemp(join(tmpdir(), "loginom-acceptance-plan-"))
    try {
      const step = doc.jobs.plan.steps.find((step: { id?: string }) => step.id === "acceptance")
      const output = join(directory, "output")
      const mock = `gh() {
        if [[ "$*" == "api repos/$GITHUB_REPOSITORY/environments/release-acceptance" ]]; then
          printf '%s\\n' "$ENVIRONMENT"
          return "$ENVIRONMENT_EXIT"
        fi
        if [[ "$*" == "api --paginate repos/$GITHUB_REPOSITORY/environments/release-acceptance/deployment-branch-policies" ]]; then
          printf '%s\\n' "$POLICIES"
          return "$POLICY_EXIT"
        fi
        return 2
      }`
      const approval = {
        type: "required_reviewers",
        prevent_self_review: true,
        reviewers: [{ type: "User", reviewer: { id: 1 } }],
      }
      const environment = {
        can_admins_bypass: false,
        protection_rules: [approval],
        deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      }
      const policy = { type: "tag", name: "v0.5.0" }
      const page = (rules: { type: string; name: string }[]) => JSON.stringify({ branch_policies: rules })
      const exact = page([policy])
      const plan = (overrides: NodeJS.ProcessEnv) =>
        Bun.spawnSync(["bash", "-eo", "pipefail", "-c", `${mock}\n${step.run}`], {
          env: {
            PATH: process.env.PATH,
            GITHUB_REPOSITORY: "gooddaytoday/loginom-ai-agent",
            GITHUB_REF_NAME: "v0.5.0",
            GITHUB_OUTPUT: output,
            ENVIRONMENT: JSON.stringify(environment),
            ENVIRONMENT_EXIT: "0",
            POLICIES: exact,
            POLICY_EXIT: "0",
            ...overrides,
          },
        })
      const withoutApproval = (overrides: Partial<typeof approval>) =>
        JSON.stringify({ ...environment, protection_rules: [{ ...approval, ...overrides }] })
      const cases = {
        "self-approval allowed": { ENVIRONMENT: withoutApproval({ prevent_self_review: false }) },
        "self-approval unconfirmed": { ENVIRONMENT: withoutApproval({ prevent_self_review: undefined }) },
        "no required reviewer": { ENVIRONMENT: withoutApproval({ reviewers: [] }) },
        "admin bypass allowed": { ENVIRONMENT: JSON.stringify({ ...environment, can_admins_bypass: true }) },
        "admin bypass unconfirmed": { ENVIRONMENT: JSON.stringify({ ...environment, can_admins_bypass: undefined }) },
        "custom policies disabled": {
          ENVIRONMENT: JSON.stringify({
            ...environment,
            deployment_branch_policy: { protected_branches: false, custom_branch_policies: false },
          }),
        },
        "protected branches allowed": {
          ENVIRONMENT: JSON.stringify({
            ...environment,
            deployment_branch_policy: { protected_branches: true, custom_branch_policies: true },
          }),
        },
        "environment API unavailable": { ENVIRONMENT_EXIT: "1" },
        "policy API unavailable": { POLICY_EXIT: "1" },
        "malformed policy response": { POLICIES: "invalid JSON" },
        "no tag policy": { POLICIES: page([]) },
        "branch rule with the same name": { POLICIES: page([{ ...policy, type: "branch" }]) },
        "wildcard tag": { POLICIES: page([{ ...policy, name: "v*" }]) },
        "wrong tag": { POLICIES: page([{ ...policy, name: "v0.5.1" }]) },
        "extra tag on another page": { POLICIES: exact + "\n" + page([{ ...policy, name: "v0.5.1" }]) },
        "extra branch on another page": { POLICIES: exact + "\n" + page([{ ...policy, type: "branch" }]) },
        "unexpected tag ref": { GITHUB_REF_NAME: "v0.5.1" },
        "tag differs in case": { GITHUB_REF_NAME: "V0.5.0" },
      } satisfies Record<string, NodeJS.ProcessEnv>
      for (const [scenario, overrides] of Object.entries(cases)) {
        const result = plan(overrides)
        expect(result.exitCode, scenario).toBe(0)
        expect(result.stdout.toString(), scenario).toContain("::notice::Acceptance mirror skipped")
        expect(await Bun.file(output).exists(), scenario).toBe(false)
      }
      const result = plan({})
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toBe("")
      expect(await Bun.file(output).text()).toBe("enabled=true\n")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test.skipIf(process.platform === "win32")("acceptance mirror runs only for the isolated S3 destination", () => {
    const step = doc.jobs["acceptance-mirror"].steps.find((step: { run?: string }) => step.run)
    const base = "https://updates-loginom.s3.cloud.ru/acceptance-050/"
    const run = (overrides: NodeJS.ProcessEnv = {}) =>
      Bun.spawnSync(["bash", "-e", "-c", `bun() { printf '%s\\n' "$@"; }\n${step.run}`], {
        env: {
          PATH: process.env.PATH,
          VERSION: "0.5.0",
          RUNNER_TEMP: "/runner temp",
          LOGINOM_UPDATES_S3_BUCKET: "updates-loginom",
          LOGINOM_UPDATES_S3_ENDPOINT: "https://s3.cloud.ru",
          FEED_BASE: base,
          ...overrides,
        },
      })
    for (const overrides of [
      { FEED_BASE: "" },
      { FEED_BASE: "https://updates-loginom.s3.cloud.ru/" },
      { FEED_BASE: "https://updates-loginom.s3.cloud.ru/stable/" },
      { FEED_BASE: "https://updates-loginom.s3.cloud.ru/unstable/" },
      { FEED_BASE: "https://updates-loginom.s3.cloud.ru/acceptance-050" },
      { FEED_BASE: "https://updates-loginom.s3.cloud.ru/acceptance-050/../unstable/" },
      { FEED_BASE: "https://other-bucket.s3.cloud.ru/acceptance-050/" },
      { LOGINOM_UPDATES_S3_BUCKET: "other-bucket" },
      { LOGINOM_UPDATES_S3_ENDPOINT: "https://s3.example.test" },
    ]) {
      const result = run(overrides)
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toMatch(/^::error::[^\n]+\n$/)
    }
    const result = run()
    expect(result.exitCode).toBe(0)
    expect(result.stdout.toString().trim().split("\n")).toEqual([
      "script/update-feed.ts",
      "mirror-release",
      "--assets",
      "/runner temp/signed",
      "--version",
      "0.5.0",
      "--channel",
      "unstable",
      "--feed-base",
      base,
    ])
  })

  test("does not publish a GitHub release", () => {
    expect(doc.permissions).toEqual({ contents: "read" })
    expect(workflow).not.toMatch(/gh release|contents: write|draft|gh-release/)
  })
})
