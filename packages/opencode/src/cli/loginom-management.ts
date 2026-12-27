import { Option, Schema } from "effect"
import { Loginom } from "@opencode-ai/schema/loginom"
import type { launchNodeHost } from "@loginom-ai-agent/loginom-host/node-client"
import { CONNECTION_CHECK_TIMEOUT_MS } from "@loginom-ai-agent/loginom-host/transport"

const setupSchema = Schema.Struct({
  url: Schema.optionalKey(Schema.String),
  username: Schema.optionalKey(Schema.String),
  // Older setup scripts still send their own MCP key; the built-in key replaced it.
  apiKey: Schema.optionalKey(Schema.String),
  password: Schema.optionalKey(Schema.String),
})
const setup = Schema.decodeUnknownOption(Schema.fromJsonString(setupSchema))
const view = Schema.decodeUnknownOption(Loginom.View)
const validation = Schema.decodeUnknownOption(Loginom.Validation)

function matchesCurrentConnection(current: Loginom.View, url: string, username: string) {
  if (current.generation <= 0 || username !== current.username) return false
  const normalize = (value: string) => {
    const address = URL.parse(value)
    if (!address) return
    address.searchParams.delete("testable")
    return address.href
  }
  const address = normalize(url)
  return address !== undefined && address === normalize(current.url)
}

export function setupCandidate(json: string, current: Loginom.View): Loginom.Candidate {
  const decoded = setup(json, { onExcessProperty: "error" })
  if (Option.isNone(decoded)) throw new Error("CLI_SETUP_INVALID")
  const url = decoded.value.url ?? current.url
  const username = decoded.value.username ?? current.username
  if (decoded.value.password === undefined && !matchesCurrentConnection(current, url, username))
    throw new Error("LOGINOM_PASSWORD_REQUIRED")
  return {
    revision: current.revision,
    url,
    username,
    password:
      decoded.value.password === undefined
        ? { operation: "preserve" }
        : decoded.value.password === ""
          ? { operation: "empty" }
          : { operation: "replace", value: decoded.value.password },
  }
}

// Every CLI command starts its own Host, so `starting` only means this process has not loaded Help yet.
// `status` reports the saved connection instead; readiness is `loginom check`.
export function statusView(current: Loginom.View) {
  if (current.state !== "starting") return current
  return { ...current, state: current.generation ? ("configured" as const) : ("unconfigured" as const) }
}

export function statusText(current: ReturnType<typeof statusView>) {
  const count = current.recoveries?.length ?? 0
  const clean = current.state !== "recoverable-error" && !count
  const lines = [
    current.generation
      ? `Подключение настроено: ${current.url}, пользователь ${current.username}.` +
        (clean ? " Незавершённых операций нет. Проверить соединение — `loginom check`." : "")
      : "Подключение не настроено — `loginom setup`.",
  ]
  if (current.state === "pending")
    lines.push("Сохранённое изменение подключения ещё не применено; отменить его — `loginom cancel-pending`.")
  if (count) {
    const word =
      count % 10 === 1 && count % 100 !== 11
        ? "операция"
        : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100)
          ? "операции"
          : "операций"
    lines.push(
      `Требуется восстановление: ${count} ${word} — проверьте сценарий в Loginom и выполните \`loginom recover\`.`,
    )
  } else if (current.state === "recoverable-error")
    lines.push(
      `Ошибка подключения${current.failure ? `: ${current.failure}` : ""}. ` +
        "Проверить соединение — `loginom check`, настроить заново — `loginom setup`.",
    )
  return lines.join("\n")
}

export async function loginomManagement(
  host: Awaited<ReturnType<typeof launchNodeHost>>,
  command: string,
  options: {
    stdinJSON: boolean
    acknowledge: boolean
    ids?: string[]
  },
) {
  const decoded = view(await host.request("connection.status", {}))
  if (Option.isNone(decoded)) throw new Error("LOGINOM_REPLY_INVALID")
  const current = decoded.value
  if (command === "status") return statusView(current)
  if (command === "cancel-pending") return host.request("connection.cancel-pending", { revision: current.revision })
  if (command === "recover") {
    if (!current.recoveries?.length) return current
    if (!options.acknowledge) {
      if (!process.stdin.isTTY) throw new Error("LOGINOM_RECOVERY_CONFIRMATION_REQUIRED")
      const { confirm, isCancel } = await import("@clack/prompts")
      const answer = await confirm({
        message: "Состояние Loginom проверено вручную. Подтвердить завершение восстановления без повтора операций?",
        initialValue: false,
        output: process.stderr,
      })
      if (isCancel(answer) || !answer) throw new Error("CLI_CANCELLED")
    }
    return host.request("connection.recover", {
      revision: current.revision,
      ids: options.ids?.length ? options.ids : current.recoveries,
    })
  }
  if (command === "check") {
    if (!current.generation) throw new Error("LOGINOM_CONFIG_REQUIRED")
    const checked = validation(
      await host.request("connection.check", setupCandidate("{}", current), CONNECTION_CHECK_TIMEOUT_MS),
    )
    if (Option.isNone(checked)) throw new Error("LOGINOM_REPLY_INVALID")
    return {
      ok: true,
      code: "LOGINOM_CONNECTION_VALID",
      help: { state: "ready" },
      browser: checked.value.browser ?? { state: "unknown" },
    }
  }
  if (command !== "setup") throw new Error("CLI_ARGUMENT_INVALID")
  const candidate = options.stdinJSON ? setupCandidate(await readSetup(), current) : await interactiveSetup(current)
  await host.request("connection.verify-resources", {})
  const checked = validation(await host.request("connection.check", candidate, CONNECTION_CHECK_TIMEOUT_MS))
  if (Option.isNone(checked)) throw new Error("LOGINOM_REPLY_INVALID")
  const saved = view(
    await host.request("connection.save", { revision: current.revision, validationId: checked.value.validationId }),
  )
  if (Option.isNone(saved)) throw new Error("LOGINOM_REPLY_INVALID")
  if (saved.value.failure) throw new Error(saved.value.failure)
  if (saved.value.state === "recoverable-error") throw new Error("LOGINOM_RECOVERY_REQUIRED")
  return saved.value
}

async function readSetup() {
  if (process.stdin.isTTY) throw new Error("CLI_STDIN_REQUIRED")
  const chunks: Buffer[] = []
  const state = { bytes: 0 }
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    state.bytes += buffer.length
    if (state.bytes > 64 * 1024) throw new Error("CLI_SETUP_TOO_LARGE")
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString("utf8")
}

async function interactiveSetup(current: Loginom.View): Promise<Loginom.Candidate> {
  if (!process.stdin.isTTY) throw new Error("CLI_STDIN_REQUIRED")
  const { password, text, select } = await import("@clack/prompts")
  const url = await text({
    message: "URL Loginom",
    defaultValue: current.url,
    initialValue: current.url,
    output: process.stderr,
  })
  if (typeof url !== "string") throw new Error("CLI_CANCELLED")
  const username = await text({
    message: "Имя пользователя",
    defaultValue: current.username,
    initialValue: current.username,
    output: process.stderr,
  })
  if (typeof username !== "string") throw new Error("CLI_CANCELLED")
  const mode = await select({
    message: "Пароль Loginom",
    output: process.stderr,
    options: [
      ...(current.hasPassword && matchesCurrentConnection(current, url, username)
        ? [{ value: "preserve", label: "Сохранить текущий" }]
        : []),
      { value: "empty", label: "Пустой пароль" },
      { value: "replace", label: "Ввести новый" },
    ],
  })
  if (typeof mode !== "string") throw new Error("CLI_CANCELLED")
  const secret = mode === "replace" ? await password({ message: "Новый пароль", output: process.stderr }) : ""
  if (typeof secret !== "string") throw new Error("CLI_CANCELLED")
  if (mode === "replace" && !secret) throw new Error("LOGINOM_PASSWORD_REQUIRED")
  return setupCandidate(
    JSON.stringify({
      url,
      username,
      ...(mode === "preserve" ? {} : { password: secret }),
    }),
    current,
  )
}
