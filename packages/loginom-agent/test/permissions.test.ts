import { describe, expect, test } from "bun:test"
import {
  classify,
  copyQuestion,
  declinedText,
  deniedKinds,
  deniedKindsText,
  deniedText,
  exportsQuestion,
  questionText,
  repeatQuestion,
  grantable,
  isDecline,
  kinds,
  ownRead,
  policyDenied,
  policyDeniedText,
  refusal,
  refusalMetadata,
  rules,
  scheduleRunDenied,
  settle,
  table,
  terminalDenied,
  withDefaults,
  type Kind,
} from "../src/permissions"

// The product's permission table (B2.6a): which permission action of the server's tools and Dock operations belongs to
// which kind of ux-spec «Разрешения», the defaults of В-30 and В-31, and the hook's word on a request.
const kind = (action: string, resources: string[] = ["*"]) => classify(action, resources)?.kind

describe("permission kinds", () => {
  test("every tool and Dock operation that acts for the user belongs to its kind", () => {
    const expected: Record<Kind, [string, string[]?][]> = {
      read: [
        ["read", ["src/a.ts"]],
        ["glob"],
        ["grep"],
        ["loginom_file_admit"],
        ["loginom_file_profile", ["data.csv"]],
        ["loginom_file_scan", ["data.csv"]],
        ["loginom_file_sample", ["data.csv"]],
        ["external_directory", ["/home/user/elsewhere/*"]],
      ],
      write: [["edit", ["report.md"]]],
      save: [
        ["loginom_dock_action_run"],
        ["loginom_dock_prepare", ["local_package"]],
        ["dashboard_publish"],
        ["dashboard_delete"],
      ],
      export: [
        ["loginom_dock_node_apply", ["exports.text"]],
        ["loginom_dock_node_apply", ["exports.excel"]],
        ["loginom_dock_node_apply", ["exports.lgd"]],
      ],
      web: [
        ["webfetch", ["https://example.com"]],
        ["websearch", ["loginom"]],
      ],
      terminal: [["shell", ["ls -la"]]],
    }
    for (const [name, requests] of Object.entries(expected))
      for (const [action, resources] of requests) expect(kind(action, resources)).toBe(name as Kind)
    expect(Object.keys(kinds).sort()).toEqual(Object.keys(expected).sort())
  })

  test("operations that change nothing outside the session belong to no kind", () => {
    for (const action of [
      "question",
      "skill",
      "subagent",
      "todowrite",
      "execute",
      "opencode_schedule_create",
      "github_create_issue",
      "loginom_find",
      "loginom_dock_diagnostics",
      "loginom_dock_action_describe",
      "loginom_dock_artifact_deliver",
      "loginom_dock_node_read",
      "loginom_dock_storage_download_start",
      "experimental_image_generate",
    ])
      expect(kind(action)).toBeUndefined()
    // A server package opened in the browser and a node that is not an export.
    expect(kind("loginom_dock_prepare")).toBeUndefined()
    expect(kind("loginom_dock_node_apply", ["transform.collapse_columns"])).toBeUndefined()
    expect(kind("loginom_dock_node_apply")).toBeUndefined()
  })

  test("defaults: project files without a question, the rest asks, the terminal is off (В-30, decision 12)", () => {
    const effect = (action: string, resources: string[] = ["*"]) => classify(action, resources)?.effect
    for (const action of ["read", "glob", "grep", "loginom_file_profile"]) expect(effect(action)).toBe("allow")
    expect(effect("external_directory")).toBe("ask")
    for (const [action, resources] of [
      ["edit"],
      ["loginom_dock_action_run"],
      ["loginom_dock_prepare", ["local_package"]],
      ["dashboard_publish"],
      ["dashboard_delete"],
      ["loginom_dock_node_apply", ["exports.excel"]],
      ["webfetch"],
      ["websearch"],
    ] as [string, string[]?][])
      expect(effect(action, resources)).toBe("ask")
    expect(effect("shell")).toBe("deny")
    // Owner decision 22.12.2026: a data file goes to Loginom without a question.
    expect(rules).toContainEqual({ action: "loginom_dock_artifact_deliver", resource: "*", effect: "allow" })
  })

  test("the defaults sit right after OpenCode's catch-all allow, below every later rule", () => {
    const build = [
      { action: "*", resource: "*", effect: "allow" as const },
      { action: "read", resource: "*.env", effect: "ask" as const },
      { action: "shell", resource: "*", effect: "ask" as const },
    ]
    expect(withDefaults(build)).toEqual([build[0], ...rules, build[1], build[2]])
    const denied = [{ action: "*", resource: "*", effect: "deny" as const }]
    expect(withDefaults(denied)).toEqual([...rules, ...denied])
  })

  test("a conversation grant excludes external directories, terminal commands and dashboard deletion", () => {
    expect(grantable(classify("edit", ["a"]))).toBe(true)
    expect(grantable(classify("external_directory", ["/x/*"]), "ask")).toBe(false)
    expect(grantable(classify("webfetch", ["https://example.com"]))).toBe(true)
    expect(grantable(classify("dashboard_publish", ["Заказы", "/a.lgp"]))).toBe(true)
    expect(grantable(classify("dashboard_delete", ["Заказы", "/a.lgp"]))).toBe(false)
    expect(grantable(classify("loginom_dock_prepare", ["local_package"]))).toBe(false)
    expect(settle({ action: "loginom_dock_prepare", resources: ["local_package"], effect: "ask" }, false, new Set(["save"])))
      .toEqual({ effect: "ask" })
    // Asked only by OpenCode's own rules (a `.env` file) or never asked by the product.
    expect(grantable(classify("read", [".env"]))).toBe(false)
    expect(grantable(classify("read", ["inside.txt"]), "ask")).toBe(true)
    expect(grantable(classify("shell", ["ls"]))).toBe(false)
    expect(grantable(classify("question", ["*"]))).toBe(false)
  })
})

test("a comparison with exports always asks in the conversation unless denied", () => {
  const request = {
    action: "loginom_dock_node_apply",
    resources: ["exports.text"],
    metadata: exportsQuestion([{ label: "Выгрузка городов" }]),
  }
  const exportGrant = new Set<Kind>(["export"])

  expect(settle({ ...request, effect: "allow" }, false, new Set())).toEqual({ effect: "ask" })
  expect(settle({ ...request, effect: "ask" }, false, exportGrant)).toEqual({ effect: "ask" })
  expect(settle({ ...request, effect: "deny" }, false, exportGrant)).toEqual({ effect: "deny" })
  expect(settle({ ...request, metadata: undefined, effect: "ask" }, false, exportGrant)).toEqual({ effect: "allow" })
})

describe("settle", () => {
  const none = new Set<Kind>()
  const source = { type: "tool", messageID: "msg", id: "call" }

  test("a request outside the kinds and a rule's answer inside them stay as the rules said", () => {
    expect(settle({ action: "question", resources: ["*"], effect: "ask" }, false, new Set(everyKind()))).toEqual({
      effect: "ask",
    })
    expect(settle({ action: "edit", resources: ["a"], effect: "ask" }, false, none)).toEqual({ effect: "ask" })
    expect(settle({ action: "edit", resources: ["a"], effect: "allow" }, false, none)).toEqual({ effect: "allow" })
  })

  test("a conversation grant answers its kind's question, not another kind's", () => {
    const granted = new Set<Kind>(["write"])
    expect(settle({ action: "edit", resources: ["a"], effect: "ask" }, false, granted)).toEqual({ effect: "allow" })
    expect(settle({ action: "webfetch", resources: ["u"], effect: "ask" }, false, granted)).toEqual({ effect: "ask" })
    // OpenCode's own `.env` question is not the product's to waive.
    expect(settle({ action: "read", resources: [".env"], effect: "ask" }, false, new Set(["read"]))).toEqual({
      effect: "ask",
    })
  })

  test("the terminal: an agent command always asks, a schedule check never runs, a subagent never runs one", () => {
    const all = new Set(everyKind())
    expect(settle({ action: "shell", resources: ["ls"], source, effect: "allow" }, false, all)).toEqual({
      effect: "ask",
    })
    expect(settle({ action: "shell", resources: ["ls"], source, effect: "ask" }, false, all)).toEqual({ effect: "ask" })
    // A schedule's check has no source; the terminal on (`allow` or `ask` from the rules) changes nothing (B2.6a2).
    for (const effect of ["allow", "ask"] as const)
      expect(settle({ action: "shell", resources: ["ls"], effect }, false, all)).toEqual({
        effect: "deny",
        message: scheduleRunDenied,
      })
    expect(settle({ action: "shell", resources: ["ls"], source, effect: "allow" }, true, all)).toEqual({
      effect: "deny",
      message: terminalDenied,
    })
  })

  test("a dashboard's deletion asks whatever allows it; a deny stays (В-102)", () => {
    const all = new Set(everyKind())
    const request = { action: "dashboard_delete", resources: ["Заказы", "/a.lgp"], source }
    expect(settle({ ...request, effect: "allow" }, false, all)).toEqual({ effect: "ask" })
    expect(settle({ ...request, effect: "ask" }, false, all)).toEqual({ effect: "ask" })
    expect(settle({ ...request, effect: "deny" }, false, all)).toEqual({ effect: "deny" })
    // A publication of the same kind is covered by the grant.
    expect(settle({ ...request, action: "dashboard_publish", effect: "ask" }, false, all)).toEqual({ effect: "allow" })
  })

  test("a subagent's own allow does not loosen a default question", () => {
    expect(settle({ action: "webfetch", resources: ["u"], effect: "allow" }, true, none)).toEqual({ effect: "ask" })
    expect(settle({ action: "external_directory", resources: ["/x/*"], effect: "allow" }, true, none)).toEqual({
      effect: "ask",
    })
    expect(settle({ action: "read", resources: ["a"], effect: "allow" }, true, none)).toEqual({ effect: "allow" })
    expect(settle({ action: "webfetch", resources: ["u"], effect: "allow" }, true, new Set(["web"]))).toEqual({
      effect: "allow",
    })
  })
})

describe("the product's own directories outside the project (B2.6a2)", () => {
  const own = ["/data/tool-output", "/res/skills", "C:\\Users\\u\\.loginom-ai-agent\\plan"]
  const outside = (resources: string[]) => ({ action: "external_directory", resources })

  test("a read inside them asks nothing; a write or another question still asks", () => {
    for (const tool of ["read", "glob", "grep"]) {
      expect(ownRead(tool, outside(["/data/tool-output/*"]), own)).toBe(true)
      expect(ownRead(tool, outside(["/res/skills/loginom-automation/references/*"]), own)).toBe(true)
      expect(ownRead(tool, outside(["C:/Users/u/.loginom-ai-agent/plan/*"]), own)).toBe(true)
    }
    for (const resources of [
      ["/data/tool-output-other/*"],
      ["/data/tool-output/*", "/x/*"],
    ])
      expect(ownRead("read", outside(resources), own)).toBe(true)
    expect(ownRead("read", outside([]), own)).toBe(false)
    for (const tool of ["write", "edit", "patch", "shell", undefined])
      expect(ownRead(tool, outside(["/data/tool-output/*"]), own)).toBe(false)
    expect(ownRead("read", { action: "read", resources: ["/data/tool-output/a.txt"] }, own)).toBe(false)
  })

  // Owner decision 22.12.2026: reading outside the project asks nothing, except hidden folders, which hold keys.
  test("a read of any other folder asks nothing; a hidden folder still asks", () => {
    for (const tool of ["read", "glob", "grep", "loginom_file_admit", "loginom_file_profile", "loginom_file_scan", "loginom_file_sample"]) {
      expect(ownRead(tool, outside(["/home/u/files/*"]), own)).toBe(true)
      expect(ownRead(tool, outside(["C:/data/u/Documents/data/*"]), own)).toBe(true)
      for (const resource of ["/home/u/.ssh/*", "/home/u/.aws/sso/*", "C:/data/u/.config/*", "/data/.hidden/*"])
        expect(ownRead(tool, outside([resource]), own)).toBe(false)
      expect(ownRead(tool, outside(["/home/u/files/*", "/home/u/.ssh/*"]), own)).toBe(false)
    }
    for (const tool of ["write", "edit", "patch", "shell", undefined])
      expect(ownRead(tool, outside(["/home/u/files/*"]), own)).toBe(false)
  })

  test("a server file that the runtime downloaded to its cache asks nothing; its neighbours still ask", () => {
    const attempt = "/home/u/.local/share/app/loginom/runtime/generations/9/chats/c/attempts/a"
    const directories = [...own, "/home/u/.local/share/app/loginom/runtime/generations/**/server-cache"]
    expect(ownRead("loginom_file_profile", outside([attempt + "/server-cache/source-x/*"]), directories)).toBe(true)
    for (const neighbour of ["/browser-profile/*", "/*", "/server-cache-other/*", "/server-cache/../browser-profile/*"])
      expect(ownRead("loginom_file_profile", outside([attempt + neighbour]), directories)).toBe(false)
  })

  test("settle allows such a read, also for a subagent", () => {
    expect(
      settle(
        { action: "external_directory", resources: ["/data/tool-output/*"], effect: "ask" },
        true,
        new Set(),
        true,
      ),
    ).toEqual({
      effect: "allow",
    })
  })
})

describe("refusals (B2.6b)", () => {
  // OpenCode's permission errors as the cause inside a call's `Tool.Error`; Core's classes stay out of the plugin.
  const declined = { _tag: "Permission.DeclinedError" }
  const blocked = (permission: string, resources: string[], reason?: string) => ({
    _tag: "Permission.BlockedError",
    rules: [],
    permission,
    resources,
    ...(reason === undefined ? {} : { reason }),
  })

  test("the user's «Отклонить» is told as such, whatever the tool", () => {
    expect(refusal(declined)).toBe(declinedText)
    expect(isDecline(declined)).toBe(true)
    expect(isDecline(new Error("Permission.DeclinedError"))).toBe(false)
    expect(isDecline(undefined)).toBe(false)
  })

  test("a rule's deny of a kind names the kind", () => {
    for (const [action, resources, kind] of [
      ["loginom_dock_action_run", ["*"], "save"],
      ["loginom_dock_prepare", ["local_package"], "save"],
      ["loginom_dock_node_apply", ["exports.excel"], "export"],
      ["edit", ["a.md"], "write"],
      ["external_directory", ["/elsewhere/*"], "read"],
      ["webfetch", ["https://example.com"], "web"],
      ["shell", ["ls"], "terminal"],
    ] as const)
      expect(refusal(blocked(action, [...resources]))).toBe(deniedText({ action, kind }))
    expect(deniedText({ action: "loginom_dock_action_run", kind: "save" })).toContain("«Сохранять пакеты в Loginom»")
  })

  test("anything else keeps its text: a reasoned deny, the user's words, an action of no kind, other failures", () => {
    for (const cause of [
      blocked("loginom_dock_action_run", ["*"], "admin says no"),
      blocked("shell", ["ls"], terminalDenied),
      { _tag: "Permission.CorrectedError", feedback: "use the copy" },
      blocked("loginom_dock_node_apply", ["transform.sort"]),
      blocked("question", ["*"]),
      new Error("Permission denied: webfetch"),
      "Permission denied: webfetch",
      undefined,
    ])
      expect([cause, refusal(cause)]).toEqual([cause, undefined])
  })
})

describe("the administrator's deny (B2.6c, В-69)", () => {
  // OpenCode's managed policy denies in its `permission.evaluate` hook, which runs before the product's, with one of
  // these reasons (`core/src/managed-policy.ts`).
  const reasons = [
    "Blocked by configuration policy",
    "Blocked by Acme's policy",
    "Blocked by your organization's policy",
  ]
  const blocked = (permission: string, resources: string[], reason?: string) => ({
    _tag: "Permission.BlockedError",
    rules: [],
    permission,
    resources,
    ...(reason === undefined ? {} : { reason }),
  })
  const source = { type: "tool", messageID: "msg", id: "call" }

  test("nothing the product allows lifts a deny that reaches its hook, and the deny keeps its text", () => {
    const all = new Set(everyKind())
    for (const [request, subagent, own] of [
      [{ action: "edit", resources: ["a"], effect: "deny" }, false, false],
      // The conversation grant, the product's own directories, a subagent.
      [{ action: "webfetch", resources: ["u"], effect: "deny" }, false, false],
      [{ action: "external_directory", resources: ["/data/tool-output/*"], effect: "deny" }, false, true],
      [{ action: "webfetch", resources: ["u"], effect: "deny" }, true, false],
      // The terminal: an agent command, a schedule check, a subagent's command.
      [{ action: "shell", resources: ["ls"], source, effect: "deny" }, false, false],
      [{ action: "shell", resources: ["ls"], effect: "deny" }, false, false],
      [{ action: "shell", resources: ["ls"], source, effect: "deny" }, true, false],
      [{ action: "question", resources: ["*"], effect: "deny" }, false, false],
    ] as const)
      expect([request, settle(request, subagent, all, own)]).toEqual([request, { effect: "deny" }])
  })

  test("the policy's deny of a kind is told as the administrator's; anything else keeps its text", () => {
    for (const reason of reasons) {
      for (const [action, resources, kind] of [
        ["loginom_dock_action_run", ["*"], "save"],
        ["loginom_dock_node_apply", ["exports.excel"], "export"],
        ["edit", ["a.md"], "write"],
        ["read", ["a.md"], "read"],
        ["webfetch", ["https://example.com"], "web"],
        ["shell", ["ls"], "terminal"],
      ] as const) {
        expect(refusal(blocked(action, [...resources], reason))).toBe(policyDeniedText({ action, kind }))
        expect(policyDenied(blocked(action, [...resources], reason))).toBe(true)
      }
      // An action of no kind keeps OpenCode's text.
      expect(refusal(blocked("github_create_issue", ["*"], reason))).toBeUndefined()
    }
    expect(policyDeniedText({ action: "webfetch", kind: "web" })).toStartWith(
      "LOGINOM_POLICY_DENIED: «Открывать сайты» (webfetch) запрещено политикой администратора",
    )
    for (const cause of [
      blocked("webfetch", ["u"]),
      blocked("webfetch", ["u"], "admin says no"),
      blocked("webfetch", ["u"], terminalDenied),
      blocked("webfetch", ["u"], "Permission webfetch needs approval, and nobody is present to give it"),
      { _tag: "Permission.DeclinedError" },
      undefined,
    ])
      expect([cause, policyDenied(cause)]).toEqual([cause, false])
    expect(refusalMetadata(policyDeniedText({ action: "edit", kind: "write" }))).toEqual({
      permissionDenied: true,
      permissionRefusal: "policy",
    })
  })
})

describe("denied kinds in the context (B2.6b2)", () => {
  // The settings' «Запрещено» for a kind: a deny for each of its table entries, after OpenCode's catch-all and the
  // product's defaults, as the rules of `build` hold them.
  const settings = withDefaults([{ action: "*", resource: "*", effect: "allow" }])
  const forbid = (kind: Kind) =>
    table
      .filter((entry) => entry.kind === kind)
      .map((entry) => ({ action: entry.action, resource: entry.resource, effect: "deny" as const }))

  test("only a kind whose every entry the rules deny is named; the terminal, off by default, never", () => {
    expect(deniedKinds(settings)).toEqual([])
    expect(deniedKinds([...settings, ...forbid("save")])).toEqual(["save"])
    expect(deniedKinds([...settings, ...forbid("web"), ...forbid("export")])).toEqual(["export", "web"])
    // One entry of the kind is not the kind: the upload of a local package stays asked.
    expect(deniedKinds([...settings, { action: "loginom_dock_action_run", resource: "*", effect: "deny" }])).toEqual([])
    // A later rule wins: the session allows again what the settings deny.
    expect(
      deniedKinds([...settings, ...forbid("save"), { action: "loginom_*", resource: "*", effect: "allow" }]),
    ).toEqual([])
    // Patterns match as in OpenCode.
    expect(deniedKinds([...settings, { action: "*", resource: "*", effect: "deny" }])).toEqual(
      everyKind().filter((kind) => kind !== "terminal"),
    )
    expect(deniedKinds([...settings, { action: "web*", resource: "*", effect: "deny" }])).toEqual(["web"])
  })

  test("a kind with an exception for some of its resources is not named", () => {
    expect(deniedKinds([...settings, ...forbid("write"), { action: "edit", resource: "notes.md", effect: "allow" }])).toEqual([])
    // The exceptions belong to the kind's own entry: an allowed import does not lift a denied export.
    expect(
      deniedKinds([
        ...settings,
        ...forbid("export"),
        { action: "loginom_dock_node_apply", resource: "imports.text", effect: "allow" },
      ]),
    ).toEqual(["export"])
    expect(
      deniedKinds([
        ...settings,
        ...forbid("export"),
        { action: "loginom_dock_node_apply", resource: "exports.text", effect: "ask" },
      ]),
    ).toEqual([])
  })

  test("the text names each denied kind as the settings do; the metadata tells a decline from a deny", () => {
    const text = deniedKindsText(["save", "web"])
    expect(text).toStartWith("LOGINOM_PERMISSIONS_DENIED: ")
    expect(text).toContain("«Сохранять пакеты в Loginom», «Открывать сайты»")
    expect(refusalMetadata(declinedText)).toEqual({ permissionDenied: true, permissionRefusal: "declined" })
    expect(refusalMetadata(deniedText({ action: "edit", kind: "write" }))).toEqual({
      permissionDenied: true,
      permissionRefusal: "denied",
    })
  })
})

const everyKind = () => Object.keys(kinds) as Kind[]

// Owner decision copy-next-to-original: the question names the folder the copy goes to.
test("the copy question names the original's folder, or «Копии агента» for a shared package", () => {
  expect(copyQuestion("/user/live-review-demo/Продажи.lgp", "/soap")).toEqual({
    loginomQuestion: "Сделать копию «Продажи.lgp» рядом с оригиналом?",
    input: { Пакет: "/user/live-review-demo/Продажи.lgp", Папка: "/soap/live-review-demo", Копия: "Продажи — правка агента.lgp" },
  })
  // The runtime takes the first free number: the card says that a number may be added and does not guess which.
  expect(copyQuestion("/soap/Продажи — правка агента.lgp").input.Копия).toBe("Продажи — правка агента.lgp")
  expect(copyQuestion("/soap/Продажи — правка агента 9.lgp").input.Копия).toBe("Продажи — правка агента.lgp")
  // An attached package is stored under a technical name, its copy is not.
  expect(copyQuestion(`/soap/${"d".repeat(64)}-0-Закупки.lgp`)).toMatchObject({
    loginomQuestion: "Сделать копию «Закупки.lgp» рядом с оригиналом?",
    input: { Копия: "Закупки — правка агента.lgp" },
  })
  expect(copyQuestion("/common/Team/План.lgp", "/soap")).toMatchObject({
    loginomQuestion: "Сделать копию «План.lgp» в «Копии агента»?",
    input: { Папка: "/soap/Копии агента" },
  })
})

// Owner decision look-and-continue (2026-12-23): data that could have left Loginom goes out again only on a direct answer.
test("a repeated send outside asks whatever was allowed before", () => {
  const request = { action: "loginom_dock_node_apply", resources: ["integration.rest_request"], effect: "allow" as const, metadata: repeatQuestion }
  expect(settle(request, false, new Set())).toEqual({ effect: "ask" })
  expect(settle(request, true, new Set(["export"]))).toEqual({ effect: "ask" })
  expect(settle({ ...request, effect: "deny" }, false, new Set())).toEqual({ effect: "deny" })
  expect(settle({ ...request, metadata: {} }, false, new Set())).toEqual({ effect: "allow" })
  expect(questionText(repeatQuestion)).toBe("Прошлый запуск мог уже отправить данные из Loginom. Отправить ещё раз?")
})
