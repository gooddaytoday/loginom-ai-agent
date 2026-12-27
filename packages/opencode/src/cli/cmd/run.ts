import {
  attachmentReceiptID,
  attachmentReceiptSource,
  createAttachmentReceipt,
} from "@loginom-ai-agent/loginom-host/attachment-receipt"
import { inputGroupIssue } from "@loginom-ai-agent/loginom-host/inputs"
import { standaloneCancellation } from "../standalone-cancellation"
import { exitCli } from "../exit"
import { runToolOutcome } from "../run-outcome"
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { FSUtil } from "@opencode-ai/core/fs-util"
// CLI entry point for `opencode run` and `opencode --mini`.
//
// Handles three modes:
//   1. Non-interactive (default): sends a single prompt, streams events to
//      stdout, and exits when the session goes idle.
//   2. Interactive local (`opencode --mini`): boots the split-footer direct mode
//      with an in-process server (no external HTTP).
//   3. Interactive attach (`opencode --mini --attach`): connects to a running
//      opencode server and runs interactive mode against it.
//
// Also supports `--command` for slash-command execution, `--format json` for
// raw event streaming, `--continue` / `--session` for session resumption,
// and `--fork` for forking before continuing.
import type { Argv } from "yargs"
import path from "path"
import { pathToFileURL } from "url"
import { fileSnapshot } from "@/util/file-snapshot"
import { stat } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { fileError, hostErrorText } from "@loginom-ai-agent/loginom-host/errors"
import { Cause, Effect, Exit } from "effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { UI } from "../ui"
import { effectCmd } from "../effect-cmd"
import { EOL } from "os"
import { Filesystem } from "@/util/filesystem"
import { DashboardSession } from "@/product/dashboard-session"
import { createOpencodeClient, type OpencodeClient, type PermissionRequest, type ToolPart } from "@opencode-ai/sdk/v2"
import { FormatError, FormatUnknownError } from "../error"
import { INTERACTIVE_INPUT_ERROR, readPromptStdin, readTerminalConfirmation, resolveInteractiveStdin } from "./run/runtime.stdin"

type ModelInput = Parameters<OpencodeClient["session"]["prompt"]>[0]["model"]

let dashboardPart: string | undefined
export function setRunDashboard(text?: string) {
  dashboardPart = text
}

function pick(value: string | undefined): ModelInput | undefined {
  if (!value) return undefined
  const [providerID, ...rest] = value.split("/")
  return {
    providerID,
    modelID: rest.join("/"),
  } as ModelInput
}

function resolveRunInput(value?: string, piped?: string): string | undefined {
  if (!value) {
    return piped
  }

  if (!piped) {
    return value
  }

  return value + "\n" + piped
}

type FilePart = {
  type: "file"
  source?: ReturnType<typeof attachmentReceiptSource>
  url: string
  filename: string
  mime: string
}

type Inline = {
  icon: string
  title: string
  description?: string
}

type SessionInfo = {
  id: string
  title?: string
  directory?: string
}

function inline(info: Inline) {
  const suffix = info.description ? UI.Style.TEXT_DIM + ` ${info.description}` + UI.Style.TEXT_NORMAL : ""
  UI.println(UI.Style.TEXT_NORMAL + info.icon, UI.Style.TEXT_NORMAL + info.title + suffix)
}

function block(info: Inline, output?: string) {
  UI.empty()
  inline(info)
  if (!output?.trim()) return
  UI.println(output)
  UI.empty()
}

function formatRunError(error: unknown) {
  return FormatError(error) ?? FormatUnknownError(error)
}

function dashboardDeletionLines(request: PermissionRequest) {
  const literal = (value: string | undefined) => JSON.stringify(value ?? "")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`)
  const count = request.metadata.publicationCount
  const confirmed = request.metadata.confirmedRemoved
  return [
    `Узел: ${literal(request.patterns[0])}`,
    `Пакет: ${literal(request.patterns[1])}`,
    ...(Number.isSafeInteger(count) ? [`Опубликованных версий к удалению: ${count}`] : []),
    ...(typeof confirmed === "number" && Number.isSafeInteger(confirmed) && confirmed > 0
      ? [`Уже подтверждено удаление версий: ${confirmed}`] : []),
    "Локальный черновик и неопубликованные правки будут удалены.",
  ]
}

async function tool(part: ToolPart) {
  try {
    const { toolInlineInfo } = await import("./run/tool")
    const next = toolInlineInfo(part)
    if (next.mode === "block") {
      block(next, next.body)
      return
    }

    inline(next)
  } catch {
    inline({
      icon: "\u2699",
      title: part.tool,
    })
  }
}

async function toolError(part: ToolPart) {
  try {
    const { toolInlineInfo } = await import("./run/tool")
    const next = toolInlineInfo(part)
    inline({
      icon: "✗",
      title: `${next.title} failed`,
      ...(next.description && { description: next.description }),
    })
    return
  } catch {
    inline({
      icon: "✗",
      title: `${part.tool} failed`,
    })
  }
}

export const RunCommand = effectCmd({
  command: "run [message..]",
  describe: "run opencode with a message",
  // --attach connects to a remote server (no local instance needed); the
  // default path runs an in-process server and needs the project instance.
  instance: (args) => !args.attach,
  // For --dir without --attach, load instance for the resolved target dir.
  // The handler also changes cwd before resolving relative attachments.
  directory: (args) => (args.dir && !args.attach ? path.resolve(process.cwd(), args.dir) : process.cwd()),
  builder: (yargs: Argv) =>
    yargs
      .positional("message", {
        describe: "message to send",
        type: "string",
        array: true,
        default: [],
      })
      .option("command", {
        describe: "the command to run, use message for args",
        type: "string",
      })
      .option("continue", {
        alias: ["c"],
        describe: "continue the last session",
        type: "boolean",
      })
      .option("session", {
        alias: ["s"],
        describe: "session id to continue",
        type: "string",
      })
      .option("fork", {
        describe: "fork the session before continuing (requires --continue or --session)",
        type: "boolean",
      })
      .option("share", {
        type: "boolean",
        describe: "deprecated: session sharing was discontinued",
        hidden: true,
      })
      .option("model", {
        type: "string",
        alias: ["m"],
        describe: "model to use in the format of provider/model",
      })
      .option("agent", {
        type: "string",
        describe: "agent to use",
      })
      .option("format", {
        type: "string",
        choices: ["default", "json"],
        default: "default",
        describe: "format: default (formatted) or json (raw JSON events)",
      })
      .option("file", {
        alias: ["f"],
        type: "string",
        array: true,
        describe: "file(s) to attach to message",
      })
      .option("title", {
        type: "string",
        describe: "title for the session (uses truncated prompt if no value provided)",
      })
      .option("attach", {
        type: "string",
        describe: "attach to a running opencode server (e.g., http://localhost:4096)",
      })
      .option("password", {
        alias: ["p"],
        type: "string",
        describe: "basic auth password (defaults to LOGINOM_AI_AGENT_SERVER_PASSWORD)",
      })
      .option("username", {
        alias: ["u"],
        type: "string",
        describe: "basic auth username (defaults to LOGINOM_AI_AGENT_SERVER_USERNAME or 'opencode')",
      })
      .option("dir", {
        type: "string",
        describe: "directory to run in, path on remote server if attaching",
      })
      .option("port", {
        type: "number",
        describe: "port for the local server (defaults to random port if no value provided)",
      })
      .option("variant", {
        type: "string",
        describe: "model variant (provider-specific reasoning effort, e.g., high, max, minimal)",
      })
      .option("thinking", {
        type: "boolean",
        describe: "show thinking blocks",
      })
      .option("mini", {
        type: "boolean",
        hidden: true,
        default: false,
      })
      .option("replay", {
        type: "boolean",
        default: true,
        hidden: true,
        describe: "replay interactive session history on resume and after resize (use --no-replay to disable)",
      })
      .option("replay-limit", {
        type: "number",
        hidden: true,
        describe: "cap visible interactive replay to the newest N messages",
      })
      .option("interactive", {
        alias: ["i"],
        type: "boolean",
        describe: "run in direct interactive split-footer mode",
        default: false,
      })
      .option("auto", {
        type: "boolean",
        describe: "auto-approve permissions that are not explicitly denied (dangerous!)",
        default: false,
      })
      .option("yolo", {
        type: "boolean",
        hidden: true,
        default: false,
      })
      .option("dangerously-skip-permissions", {
        type: "boolean",
        hidden: true,
        default: false,
      })
      .option("demo", {
        type: "boolean",
        default: false,
        hidden: true,
        describe: "enable direct interactive demo slash commands; pass one as the message to run it immediately",
      }),
  handler: Effect.fn("Cli.run")(function* (args) {
    const { Agent } = yield* Effect.promise(() => import("@/agent/agent"))
    const { RuntimeFlags } = yield* Effect.promise(() => import("@/effect/runtime-flags"))
    const { InstanceRef } = yield* Effect.promise(() => import("@/effect/instance-ref"))
    const { ServerAuth } = yield* Effect.promise(() => import("@/server/auth"))
    const { Provider } = yield* Effect.promise(() => import("@/provider/provider"))
    const agentSvc = yield* Agent.Service
    const flags = yield* RuntimeFlags.Service
    const localInstance = yield* InstanceRef
    const provider = yield* Provider.Service
    const requested = pick(args.model)
    if (requested && !args.attach && !args.mini) {
      const resolved = yield* provider
        .getModel(ProviderV2.ID.make(requested.providerID), ModelV2.ID.make(requested.modelID))
        .pipe(Effect.exit)
      if (Exit.isFailure(resolved)) {
        const err = Cause.squash(resolved.cause)
        const message = formatRunError(err) ?? (err instanceof Error ? err.message : String(err))
        if (args.format === "json") {
          process.stdout.write(
            JSON.stringify({
              type: "error",
              timestamp: Date.now(),
              sessionID: "",
              error: {
                name: Provider.ModelNotFoundError.isInstance(err) ? "ProviderModelNotFoundError" : "Unknown",
                data: { message: Provider.ModelNotFoundError.isInstance(err) ? err.message : message },
              },
            }) + EOL,
          )
        } else {
          UI.error(message)
        }
        process.exitCode = 1
        // Standalone must return so host cleanup can run; do not throw into CLI_RUN_FAILED.
        if (!process.env.LOGINOM_AI_AGENT_CLI_ROOT) exitCli(1)
        return
      }
    }
    yield* Effect.promise(async () => {
      const rawMessage = [...args.message, ...(args["--"] || [])].join(" ")
      const interactive = args.mini
      const auto = args.auto || args.yolo || args["dangerously-skip-permissions"]
      const thinking = interactive ? (args.thinking ?? true) : (args.thinking ?? false)
      const die = (message: string): never => {
        UI.error(message)
        exitCli(1)
      }
      const dieInteractive = (error: unknown): never => {
        if (error instanceof Error && error.message === INTERACTIVE_INPUT_ERROR) {
          die(error.message)
        }

        throw error
      }

      let message = [...args.message, ...(args["--"] || [])]
        .map((arg) => (arg.includes(" ") ? `"${arg.replace(/"/g, '\\"')}"` : arg))
        .join(" ")

      if (interactive && args.command) {
        die("--mini cannot be used with --command")
      }

      if (interactive && args._?.[0] !== "mini") {
        die("--mini must be used without the run subcommand")
      }

      if (args.demo && !interactive) {
        die("--demo requires --mini")
      }

      if (interactive && args.format === "json") {
        die("--mini cannot be used with --format json")
      }

      if (args["replay-limit"] !== undefined && !interactive) {
        die("--replay-limit requires --mini")
      }

      if (
        args["replay-limit"] !== undefined &&
        (!Number.isInteger(args["replay-limit"]) || args["replay-limit"] <= 0)
      ) {
        die("--replay-limit must be a positive integer")
      }

      if (interactive && !process.stdout.isTTY) {
        die("--mini requires a TTY stdout")
      }

      if (interactive) {
        try {
          resolveInteractiveStdin().cleanup?.()
        } catch (error) {
          dieInteractive(error)
        }
      }

      const replay = args.replay === false ? false : args.replay || args["replay-limit"] !== undefined

      const root = Filesystem.resolve(process.env.PWD ?? process.cwd())
      const directory = (() => {
        if (args.attach) return args.dir
        const target = !args.dir ? root : path.isAbsolute(args.dir) ? args.dir : path.join(root, args.dir)
        try {
          if (DashboardSession.isDashboardWork(target)) {
            // The SDK keeps the project directory while the process survives removing it.
            const work = Filesystem.resolve(target)
            process.chdir(DashboardSession.dashboardRoot())
            return work
          }
          if (!args.dir) return root
          process.chdir(target)
          return process.cwd()
        } catch {
          UI.error("Failed to change directory to " + args.dir)
          exitCli(1)
        }
      })()
      const attachHeaders = args.attach
        ? ServerAuth.headers({ password: args.password, username: args.username })
        : undefined
      const attachSDK = (dir?: string) => {
        return createOpencodeClient({
          baseUrl: args.attach!,
          directory: dir,
          headers: attachHeaders,
        })
      }

      const files: FilePart[] = []
      if (args.file) {
        const list = Array.isArray(args.file) ? args.file : [args.file]

        for (const filePath of list) {
          const resolvedPath = path.resolve(args.attach ? root : (directory ?? root), filePath)
          const info = await stat(resolvedPath).catch((error) => {
            UI.error(hostErrorText(fileError(error)) + " Путь: " + resolvedPath)
            return exitCli(1)
          })
          const isDirectory = info.isDirectory()
          if ((args.attach || process.env.LOGINOM_AI_AGENT_CLI_ROOT) && isDirectory) {
            UI.error(
              hostErrorText("LOGINOM_FILE_NOT_REGULAR") +
                ". Cannot attach local directory without a shared filesystem: " +
                filePath,
            )
            exitCli(1)
          }

          const detected = FSUtil.mimeType(resolvedPath)
          if (!args.attach && detected === "application/x-loginom-package") {
            if (!info.isFile()) {
              UI.error(hostErrorText("LOGINOM_FILE_NOT_REGULAR") + " Путь: " + resolvedPath)
              exitCli(1)
            }
            files.push({
              type: "file",
              url: pathToFileURL(resolvedPath).href,
              filename: path.basename(resolvedPath),
              mime: detected,
            })
            continue
          }

          // These data formats cannot be serialized as provider file parts.
          // Keep local bytes behind the same owned receipt used for large files.
          const binary = detected === "application/octet-stream" || detected === "application/vnd.ms-excel"
          if (info.isFile() && (info.size > 10 * 1024 * 1024 || (!args.attach && binary))) {
            if (args.attach) {
              UI.error("Large local attachments require a local backend with a shared filesystem")
              exitCli(1)
            }
            const reference = await createAttachmentReceipt(resolvedPath)
            files.push({
              type: "file",
              url: pathToFileURL(resolvedPath).href,
              filename: path.basename(resolvedPath),
              mime: detected,
              source: attachmentReceiptSource(reference),
            })
            continue
          }

          const content = await (async () => {
            if (!args.attach && !process.env.LOGINOM_AI_AGENT_CLI_ROOT) return
            return fileSnapshot(resolvedPath).catch((error: unknown) => {
              UI.error(hostErrorText(error) + " Путь: " + resolvedPath)
              return exitCli(1)
            })
          })()
          const text = content?.toString("utf8")
          // Retain non-UTF8 snapshots verbatim with their detected MIME. Model
          // serialization may describe CSV, but admission receives this data URL.
          const mime =
            content === undefined
              ? isDirectory
                ? "application/x-directory"
                : "text/plain"
              : content && text !== undefined && Buffer.from(text, "utf8").equals(content)
                ? "text/plain"
                : detected

          files.push({
            type: "file",
            url: content ? `data:${mime};base64,${content.toString("base64")}` : pathToFileURL(resolvedPath).href,
            filename: path.basename(resolvedPath),
            mime,
          })
        }
        const { inputGroupErrorMessage, isLoginomPackage, loginomAdmissionFile } = await import(
          "@/product/attachment-resolver"
        )
        const attachmentIssue = inputGroupIssue(
          files.flatMap<{ name: string }>((file) => {
            if (file.url.startsWith("data:")) return loginomAdmissionFile(file)
            if (
              !file.url.startsWith("file:") ||
              file.mime === "application/x-directory" ||
              isLoginomPackage(file.mime, file.filename) ||
              attachmentReceiptID(file.source?.text.value)
            )
              return []
            return [{ name: file.filename }]
          }),
        )
        if (attachmentIssue) {
          UI.error(inputGroupErrorMessage(attachmentIssue))
          exitCli(1)
        }
      }

      const stdin = await readPromptStdin(!!process.env.LOGINOM_AI_AGENT_CLI_ROOT)
      if (stdin.cancelled) {
        process.exitCode = 130
        if (args.format === "json")
          process.stdout.write(
            JSON.stringify({ type: "error", error: { name: "CLI_CANCELLED", data: { message: "CLI_CANCELLED" } } }) +
              "\n",
          )
        process.stderr.write("CLI_CANCELLED\n")
        return
      }
      const piped = stdin.text
      message = resolveRunInput(message, piped) ?? ""
      const initialInput = resolveRunInput(rawMessage, piped)

      if (message.trim().length === 0 && !args.command && !interactive) {
        UI.error("You must provide a message or a command")
        exitCli(process.env.LOGINOM_AI_AGENT_CLI_ROOT ? 2 : 1)
      }

      if (args.fork && !args.continue && !args.session) {
        UI.error("--fork requires --continue or --session")
        exitCli(process.env.LOGINOM_AI_AGENT_CLI_ROOT ? 2 : 1)
      }

      const rules: PermissionV1.Ruleset = interactive
        ? []
        : [
            {
              permission: "question",
              action: "deny",
              pattern: "*",
            },
            {
              permission: "plan_enter",
              action: "deny",
              pattern: "*",
            },
            {
              permission: "plan_exit",
              action: "deny",
              pattern: "*",
            },
            ...(process.env.LOGINOM_AI_AGENT_CLI_ROOT
              ? [{ permission: "todowrite", action: "deny" as const, pattern: "*" }]
              : []),
          ]

      function title() {
        if (args.title === undefined) return
        if (args.title !== "") return args.title
        return message.slice(0, 50) + (message.length > 50 ? "..." : "")
      }

      async function session(sdk: OpencodeClient): Promise<SessionInfo | undefined> {
        if (args.session) {
          const current = await sdk.session
            .get({
              sessionID: args.session,
            })
            .catch(() => undefined)

          if (!current?.data) {
            UI.error("Session not found")
            exitCli(1)
          }

          if (args.fork) {
            const forked = await sdk.session.fork({
              sessionID: args.session,
            })
            const id = forked.data?.id
            if (!id) {
              return
            }

            return {
              id,
              title: forked.data?.title ?? current.data.title,
              directory: forked.data?.directory ?? current.data.directory,
            }
          }

          return {
            id: current.data.id,
            title: current.data.title,
            directory: current.data.directory,
          }
        }

        const base = args.continue ? (await sdk.session.list()).data?.find((item) => !item.parentID) : undefined

        if (base && args.fork) {
          const forked = await sdk.session.fork({
            sessionID: base.id,
          })
          const id = forked.data?.id
          if (!id) {
            return
          }

          return {
            id,
            title: forked.data?.title ?? base.title,
            directory: forked.data?.directory ?? base.directory,
          }
        }

        if (base) {
          return {
            id: base.id,
            title: base.title,
            directory: base.directory,
          }
        }

        const name = title()
        const result = await sdk.session.create({
          title: name,
          permission: [...rules],
        })
        const id = result.data?.id
        if (!id) {
          return
        }

        return {
          id,
          title: result.data?.title ?? name,
          directory: result.data?.directory,
        }
      }

      async function share(_sdk: OpencodeClient, _sessionID: string) {
        if (args.share) UI.println(UI.Style.TEXT_DANGER_BOLD + "!  Session sharing has been discontinued")
      }

      async function createFreshSession(
        sdk: OpencodeClient,
        input: { agent: string | undefined; model: ModelInput | undefined; variant: string | undefined },
      ): Promise<SessionInfo> {
        const result = await sdk.session.create({
          title: args.title !== undefined && args.title !== "" ? args.title : undefined,
          agent: input.agent,
          model: input.model
            ? {
                providerID: input.model.providerID,
                id: input.model.modelID,
                variant: input.variant,
              }
            : undefined,
          permission: [...rules],
        })
        const id = result.data?.id
        if (!id) {
          throw new Error("Failed to create session")
        }

        void share(sdk, id).catch(() => {})
        return {
          id,
          title: result.data?.title,
        }
      }

      async function current(sdk: OpencodeClient): Promise<string> {
        if (!args.attach) {
          return directory ?? root
        }

        const next = await sdk.path
          .get()
          .then((x) => x.data?.directory)
          .catch(() => undefined)
        if (next) {
          return next
        }

        UI.error("Failed to resolve remote directory")
        exitCli(1)
      }

      async function localAgent() {
        if (!args.agent) return undefined
        const name = args.agent

        const entry = await Effect.runPromise(
          agentSvc.get(name).pipe(Effect.provideService(InstanceRef, localInstance)),
        )
        if (!entry) {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `agent "${name}" not found. Falling back to default agent`,
          )
          return undefined
        }
        if (entry.mode === "subagent") {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `agent "${name}" is a subagent, not a primary agent. Falling back to default agent`,
          )
          return undefined
        }
        return name
      }

      async function attachAgent(sdk: OpencodeClient) {
        if (!args.agent) return undefined
        const name = args.agent

        const modes = await sdk.app
          .agents(undefined, { throwOnError: true })
          .then((x) => x.data ?? [])
          .catch(() => undefined)

        if (!modes) {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `failed to list agents from ${args.attach}. Falling back to default agent`,
          )
          return undefined
        }

        const agent = modes.find((a) => a.name === name)
        if (!agent) {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `agent "${name}" not found. Falling back to default agent`,
          )
          return undefined
        }

        if (agent.mode === "subagent") {
          UI.println(
            UI.Style.TEXT_WARNING_BOLD + "!",
            UI.Style.TEXT_NORMAL,
            `agent "${name}" is a subagent, not a primary agent. Falling back to default agent`,
          )
          return undefined
        }

        return name
      }

      async function pickAgent(sdk: OpencodeClient) {
        if (!args.agent) return undefined
        if (args.attach) {
          return attachAgent(sdk)
        }

        return localAgent()
      }

      async function execute(sdk: OpencodeClient) {
        const sess = await session(sdk)
        if (!sess?.id) {
          UI.error("Session not found")
          exitCli(1)
        }
        const sessionID = sess.id

        function emit(type: string, data: Record<string, unknown>) {
          if (args.format === "json") {
            process.stdout.write(
              JSON.stringify({
                type,
                timestamp: Date.now(),
                sessionID,
                ...data,
              }) + EOL,
            )
            return true
          }
          return false
        }

        // Consume one subscribed event stream for the active session and mirror it
        // to stdout/UI. `client` is passed explicitly because attach mode may
        // rebind the SDK to the session's directory after the subscription is
        // created, and replies issued from inside the loop must use that client.
        async function loop(
          client: OpencodeClient,
          events: Awaited<ReturnType<typeof sdk.event.subscribe>>,
          signal: AbortSignal,
        ) {
          const toggles = new Map<string, boolean>()
          const outcome = runToolOutcome()
          const sessions = new Set([sessionID])
          let error: string | undefined

          for await (const event of events.stream) {
            if (event.type === "session.created" && event.properties.info.parentID) {
              if (sessions.has(event.properties.info.parentID)) sessions.add(event.properties.info.id)
            }

            if (
              event.type === "message.updated" &&
              event.properties.sessionID === sessionID &&
              event.properties.info.role === "assistant" &&
              args.format !== "json" &&
              toggles.get("start") !== true
            ) {
              UI.empty()
              UI.println(`> ${event.properties.info.agent} · ${event.properties.info.modelID}`)
              UI.empty()
              toggles.set("start", true)
            }

            if (event.type === "message.part.updated") {
              const part = event.properties.part
              if (part.sessionID !== sessionID) continue

              if (part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")) {
                if (process.env.LOGINOM_AI_AGENT_CLI_ROOT) outcome.observe(part)
                if (
                  process.env.LOGINOM_AI_AGENT_CLI_ROOT &&
                  part.state.status === "error" &&
                  part.state.metadata?.permissionDenied === true
                ) {
                  error = "CLI_PERMISSION_REJECTED"
                  emit("error", { error: { name: error, data: { message: error } } })
                }
                if (emit("tool_use", { part })) continue
                if (part.state.status === "completed") {
                  await tool(part)
                  continue
                }
                await toolError(part)
                UI.error(part.state.error)
              }

              if (
                part.type === "tool" &&
                part.tool === "task" &&
                part.state.status === "running" &&
                args.format !== "json"
              ) {
                if (toggles.get(part.id) === true) continue
                await tool(part)
                toggles.set(part.id, true)
              }

              if (part.type === "step-start") {
                if (emit("step_start", { part })) continue
              }

              if (part.type === "step-finish") {
                if (emit("step_finish", { part })) continue
              }

              if (part.type === "text" && part.time?.end) {
                if (emit("text", { part })) continue
                const text = part.text.trim()
                if (!text) continue
                if (!process.stdout.isTTY) {
                  process.stdout.write(text + EOL)
                  continue
                }
                UI.empty()
                UI.println(text)
                UI.empty()
              }

              if (part.type === "reasoning" && part.time?.end && thinking) {
                if (emit("reasoning", { part })) continue
                const text = part.text.trim()
                if (!text) continue
                const line = `Thinking: ${text}`
                if (process.stdout.isTTY) {
                  UI.empty()
                  UI.println(`${UI.Style.TEXT_DIM}\u001b[3m${line}\u001b[0m${UI.Style.TEXT_NORMAL}`)
                  UI.empty()
                  continue
                }
                process.stdout.write(line + EOL)
              }
            }

            if (event.type === "session.error") {
              const props = event.properties
              if ((props.sessionID !== undefined && props.sessionID !== sessionID) || !props.error) continue
              let err = String(props.error.name)
              if ("data" in props.error && props.error.data && "message" in props.error.data) {
                err = String(props.error.data.message)
              }
              if (props.sessionID === undefined) {
                // Discovery diagnostics are global and do not fail the active run.
                UI.println(UI.Style.TEXT_WARNING_BOLD + "!", UI.Style.TEXT_NORMAL, err)
                continue
              }
              error = error ? error + EOL + err : err
              // Stop on the error event. Waiting for idle is the #27371 hang:
              // getModel dies, the SDK call may still be pending, and idle
              // never arrives. JSON errors come from the prompt result so this
              // path does not emit a second record.
              if (args.format !== "json") UI.error(err)
              break
            }

            if (event.type === "session.status" && event.properties.sessionID === sessionID) {
              emit("session.status", { status: event.properties.status })
              if (event.properties.status.type === "idle") break
            }

            if (event.type === "permission.asked") {
              const permission = event.properties
              if (!sessions.has(permission.sessionID)) continue

              if (permission.permission === "dashboard_delete") {
                const confirmationSignal = standaloneCancellation()
                const replySignal = confirmationSignal ? AbortSignal.any([confirmationSignal, signal]) : signal
                const choice = "Удалить " + randomBytes(4).toString("hex")
                const once = await readTerminalConfirmation(
                  [...dashboardDeletionLines(permission), `Введите «${choice}» для подтверждения или «Отмена» для отказа.`, ""].join(EOL),
                  choice,
                  replySignal,
                )
                await client.permission.reply({
                  requestID: permission.id,
                  reply: once && !replySignal.aborted ? "once" : "reject",
                })
                continue
              }

              if (auto) {
                await client.permission.reply({
                  requestID: permission.id,
                  reply: "once",
                })
              } else {
                if (process.env.LOGINOM_AI_AGENT_CLI_ROOT) {
                  error = "CLI_PERMISSION_REJECTED"
                  emit("error", { error: { name: error, data: { message: error } } })
                }
                UI.println(
                  UI.Style.TEXT_WARNING_BOLD + "!",
                  UI.Style.TEXT_NORMAL +
                    (permission.permission === "dashboard_publish"
                      ? `Публикация отклонена: dashboard_publish (${permission.patterns.join(", ")}) требует явного согласия. Для подтверждения в CLI укажите --auto.`
                      : `permission requested: ${permission.permission} (${permission.patterns.join(", ")}); auto-rejecting`),
                )
                await client.permission.reply({
                  requestID: permission.id,
                  reply: "reject",
                })
              }
            }
          }
          const connectionFailure = outcome.connectionFailure()
          if (process.env.LOGINOM_AI_AGENT_CLI_ROOT && connectionFailure && !error) {
            error = connectionFailure
            if (!emit("error", { error: { name: error, data: { message: error } } })) UI.error(error)
          }
          if (process.env.LOGINOM_AI_AGENT_CLI_ROOT && outcome.failed() && !error) {
            error = "CLI_TOOL_FAILED"
            if (!emit("error", { error: { name: error, data: { message: error } } })) UI.error(error)
          }
          return error
        }
        const cwd = args.attach ? (directory ?? sess.directory ?? (await current(sdk))) : (directory ?? root)
        const client = args.attach ? attachSDK(cwd) : sdk

        // Validate agent if specified
        const agent = await pickAgent(client)

        await share(client, sessionID)

        if (!interactive) {
          const subscription = new AbortController()
          const events = await client.event.subscribe(undefined, { signal: subscription.signal })
          const completed = loop(client, events, subscription.signal).catch((e) => {
            if (subscription.signal.aborted) return
            console.error(e)
            process.exitCode = 1
          })
          const cancellation: { pending?: Promise<void> } = {}
          const interrupt = () => {
            if (cancellation.pending) return
            cancellation.pending = client.session.abort({ sessionID }).then((result) => {
              if (result.error) throw new Error("CLI_CANCEL_FAILED")
            })
            // Await and report failure from finally; never leak an unhandled rejection.
            void cancellation.pending.catch(() => {})
          }
          if (process.env.LOGINOM_AI_AGENT_CLI_ROOT) process.on("SIGINT", interrupt)
          async function finish() {
            if (args.attach) return
            const error = await completed
            if (error) process.exitCode = error === "LOGINOM_CONFIG_REQUIRED" ? 2 : 1
          }
          let rejected = false

          try {
            if (standaloneCancellation()?.aborted) {
              interrupt()
              return
            }
            if (args.command) {
              const result = await client.session.command({
                sessionID,
                agent,
                model: args.model,
                command: args.command,
                arguments: message,
                variant: args.variant,
                parts: files,
              })
              if (result.error) {
                if (!emit("error", { error: result.error })) UI.error(formatRunError(result.error))
                process.exitCode = 1
                rejected = true
                return
              }
              await finish()
              return
            }

            const model = pick(args.model)
            const result = await client.session.prompt({
              sessionID,
              agent,
              model,
              variant: args.variant,
              parts: [
                ...files,
                { type: "text", text: message },
                ...(dashboardPart ? [{ type: "text" as const, text: dashboardPart, synthetic: true }] : []),
              ],
            })
            if (result.error) {
              if (!emit("error", { error: result.error })) UI.error(formatRunError(result.error))
              process.exitCode = 1
              rejected = true
              return
            }
            await finish()
            return
          } finally {
            try {
              subscription.abort()
              // A rejected prompt already has a nonzero exit. Do not wait for
              // idle or SSE close — that wait is how #27371 hung in CI.
              if (!rejected) await completed
              if (cancellation.pending) {
                await cancellation.pending
                process.exitCode = 130
                emit("error", { error: { name: "CLI_CANCELLED", data: { message: "CLI_CANCELLED" } } })
              }
            } finally {
              process.off("SIGINT", interrupt)
            }
          }
          // Legacy CLI owns the process. Leave after a rejected prompt so
          // instance dispose / worker teardown cannot outlive the error.
          if (rejected && !process.env.LOGINOM_AI_AGENT_CLI_ROOT) {
            exitCli(1)
          }
          return
        }

        const model = pick(args.model)
        const { runInteractiveMode } = await import("./run/runtime")
        try {
          await runInteractiveMode({
            sdk: client,
            directory: cwd,
            sessionID,
            sessionTitle: sess.title,
            resume: Boolean(args.session || args.continue) && !args.fork,
            replay,
            replayLimit: args["replay-limit"],
            agent,
            model,
            variant: args.variant,
            files,
            initialInput,
            createSession: createFreshSession,
            thinking,
            backgroundSubagents: flags.experimentalBackgroundSubagents,
            demo: args.demo,
          })
        } catch (error) {
          dieInteractive(error)
        }
        return
      }

      if (interactive && !args.attach && !args.session && !args.continue) {
        const model = pick(args.model)
        const { runInteractiveLocalMode } = await import("./run/runtime")
        const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const { Server } = await import("@/server/server")
          const request = new Request(input, init)
          const headers = new Headers(request.headers)
          const auth = ServerAuth.header()
          if (auth) headers.set("Authorization", auth)
          return Server.Default().app.fetch(new Request(request, { headers }))
        }) as typeof globalThis.fetch

        try {
          return await runInteractiveLocalMode({
            directory: directory ?? root,
            fetch: fetchFn,
            resolveAgent: localAgent,
            session,
            share,
            createSession: createFreshSession,
            agent: args.agent,
            model,
            variant: args.variant,
            replay,
            replayLimit: args["replay-limit"],
            files,
            initialInput,
            thinking,
            backgroundSubagents: flags.experimentalBackgroundSubagents,
            demo: args.demo,
          })
        } catch (error) {
          dieInteractive(error)
        }
      }

      if (args.attach) {
        const sdk = attachSDK(directory)
        return await execute(sdk)
      }

      const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const { Server } = await import("@/server/server")
        const request = new Request(input, init)
        const headers = new Headers(request.headers)
        const auth = ServerAuth.header()
        if (auth) headers.set("Authorization", auth)
        return Server.Default().app.fetch(new Request(request, { headers }))
      }) as typeof globalThis.fetch
      const sdk = createOpencodeClient({
        baseUrl: "http://opencode.internal",
        fetch: fetchFn,
        directory,
      })
      await execute(sdk)
    })
  }),
})

type MiniCommandInput = {
  directory?: string
  attach?: string
  password?: string
  username?: string
  continue?: boolean
  session?: string
  fork?: boolean
  model?: string
  agent?: string
  prompt?: string
  replay?: boolean
  replayLimit?: number
  demo?: boolean
}

export async function runMini(input: MiniCommandInput) {
  if (!RunCommand.handler) throw new Error("Mini command handler is unavailable")
  await RunCommand.handler({
    $0: "opencode",
    _: ["mini"],
    message: input.prompt ? [input.prompt] : [],
    command: undefined,
    continue: input.continue,
    session: input.session,
    fork: input.fork,
    share: undefined,
    model: input.model,
    agent: input.agent,
    format: "default",
    file: undefined,
    title: undefined,
    attach: input.attach,
    password: input.password,
    username: input.username,
    dir: input.directory,
    port: undefined,
    variant: undefined,
    thinking: undefined,
    mini: true,
    interactive: false,
    replay: input.replay ?? true,
    "replay-limit": input.replayLimit,
    replayLimit: input.replayLimit,
    auto: false,
    yolo: false,
    "dangerously-skip-permissions": false,
    dangerouslySkipPermissions: false,
    demo: input.demo ?? false,
  })
}
