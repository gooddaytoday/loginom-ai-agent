# opencode database guide

## Standalone CLI implementation

- `src/standalone.ts` is the new early CLI entry; `src/cli/standalone.ts` selects and guards the profile before importing backend code. Do not route the standalone binary directly through the legacy eager `src/index.ts`.
- `LOGINOM_AI_AGENT_CLI_PROFILE` selects an absolute profile; only the bootstrap sets internal `LOGINOM_AI_AGENT_CLI_ROOT` for Global and worker inheritance. Clear inherited Desktop auth/config/DB overrides before backend imports. Keep project config discovery, but omit the implicit home `.loginom-ai-agent` global fallback.
- Hold `.writer` until backend and private host cleanup completes. Never steal a guard based on age/PID, and leave it after unconfirmed cleanup. `loginom recover` must not remove it.
- The common profile boundary releases its own TMP alias and nonce-checked guard after a `NodeHostStartupError` only when `cleanupConfirmed` is true, then rethrows the original startup error. Other rejected callbacks retain the guard. Keep startup launch outside broad command catches so startup codes and harness `infra_error` classification remain intact. Signals or host exit alone cannot prove runtime/browser cleanup.
- The current entry handles help/version and Loginom setup/check/status/cancel-pending/recover through the private Node host. `setup --stdin-json` preserves absent secrets and treats an explicit empty password separately. Interactive prompts send output to stderr and mask secrets; noninteractive setup requires stdin JSON, recovery requires `--acknowledge`. Never route prompt stdin into setup. First-setup GUI/TTY/stdin-json evidence is versioned in the [isolation journal](../../docs/testing/loginom-ai-agent/package-docs-implementation.md); it does not cover every installed management/recovery scenario.
- Management setup may save a valid Help key despite a recognized browser login warning. `loginom check` returns separate Help and browser statuses without a validation token or credentials; `loginom status` reports the current browser status, which is unknown after restore until an explicit check or chat runtime startup. JSON state/code values remain machine contracts. Source process tests do not establish installed CLI or interactive TTY acceptance.

- Ordinary standalone run reaches the model without an API key or ready connection; strict recovery remains mandatory before it. Explicit loginom-automation commands retain Help preflight. An unresolved lazy loginom_dock_prepare configuration refusal emits LOGINOM_CONFIG_REQUIRED and exits 2; connection and the four recognized browser admission failures emit LOGINOM_CONNECTION_NOT_READY and exit 1. A confirmed successful retry with identical arguments clears that refusal. Pending/error results and unrelated tools do not. Help failures and ordinary scenario-operation errors retain their previous outcome behavior; cancellation, permissions and recovery keep their own contracts. Installed acceptance remains separate.
- `providers` (`auth`) and `models` use existing backend commands in the guarded CLI profile without starting a Loginom host. Live OAuth/TTY acceptance remains pending.
- Development runs require `LOGINOM_AI_AGENT_CLI_BUNDLE` with `bin/node` and built `host/node-host.mjs`. Installed resolution uses the executable's own payload and verifies the complete CLI manifest before setting `LOGINOM_AI_AGENT_RESOURCES`; no development override is required. Default TUI dispatch and the private worker Loginom bridge are wired. Versioned native PTY checks cover discovery, slash activation, permissions and the full local report pipeline; the complete installed live-model TUI matrix remains open. `run` checks strict recovery before the existing v1 RunCommand and waits for Help only for explicit `loginom-automation` commands. Cleanup must abort the event subscription, dispose the loaded HttpApiApp web handler scope, dispose AppRuntime, disconnect the adapter and await Node host exit before releasing the guard. The standalone executable flushes stdout/stderr and explicitly exits only after that successful cleanup path; failed cleanup must retain the guard. System proxy is applied by `applyCliSystemProxy` after the Loginom host launch for `run`/`tui`, and before AppRuntime for `providers`/`auth`/`models`. Failures go to stderr as `SYSTEM_PROXY_NOT_APPLIED` and, for the TUI, into the startup `warning` argument shown as a toast. They must not change the command's exit code or JSON stdout. Do not report installed CLI acceptance from source process tests.

- Build standalone native entry with `bun script/build.ts --standalone --single --skip-install` using the project-pinned Bun. Output is isolated in `dist-standalone`; this is not the complete Loginom resource archive. Model snapshot is embedded from Product pins.

- Standalone update notices use only the build-time `LOGINOM_AI_AGENT_UPDATE_FEED`, never upstream feeds. Empty means no checks. Feed and download URLs must use HTTPS. The notification runs alongside the command with a 2.5 s timeout and a daily attempt stamp in `data/update-notifier.json`; command completion cancels it. It writes one line to terminal stderr only, honors CI and `LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER=1`, and never installs a binary. `config/updates.json` in the CLI profile may select `{"channel":"stable"}` or `{"channel":"unstable"}` (default stable). The machine `policy.json` overrides this channel and disables notices with `{"updates":"off"}`: `/etc/loginom-ai-agent/` on Linux, `%ProgramData%\\Loginom AI Agent\\` on Windows, `/Library/Application Support/Loginom AI Agent/` on macOS. The shared `@loginom-ai-agent/product/update-signature` module owns the keys and verifies the exact `cli.json` bytes before any notice; malformed or unavailable metadata stays silent. Source tests do not establish installed/native acceptance.

## Database

- **Schema**: Drizzle schema lives in `packages/core/src/**/*.sql.ts`.
- **Migrations**: database migrations live in `packages/core` and are applied by core.

## Development server

- Running `bun dev` from `packages/opencode` starts the live interactive TUI. Do not run it as a blocking foreground command when you need to inspect the result.
- Start it in `tmux` instead: `tmux new-session -d -s opencode-dev 'bun dev'`.
- Capture the current TUI output with: `tmux capture-pane -pt opencode-dev`.
- Stop the session explicitly when done: `tmux kill-session -t opencode-dev`.

# Module shape

Do not use `export namespace Foo { ... }` for module organization. It is not
standard ESM, it prevents tree-shaking, and it breaks Node's native TypeScript
runner. Use flat top-level exports combined with a self-reexport at the bottom
of the file:

```ts
// src/foo/foo.ts
export interface Interface { ... }
export class Service extends Context.Service<Service, Interface>()("@opencode/Foo") {}
export const layer = Layer.effect(Service, ...)
export const defaultLayer = layer.pipe(...)

export * as Foo from "./foo"
```

Consumers import the namespace projection:

```ts
import { Foo } from "@/foo/foo"

yield * Foo.Service
Foo.layer
Foo.defaultLayer
```

Namespace-private helpers stay as non-exported top-level declarations in the
same file — they remain inaccessible to consumers (they are not projected by
`export * as`) but are usable by the file's own code.

## When the file is an `index.ts`

If the module is `foo/index.ts` (single-namespace directory), use `"."` for
the self-reexport source rather than `"./index"`:

```ts
// src/foo/index.ts
export const thing = ...

export * as Foo from "."
```

## Multi-sibling directories

For directories with several independent modules (e.g. `src/session/`,
`src/config/`), keep each sibling as its own file with its own self-reexport,
and do not add a barrel `index.ts`. Consumers import the specific sibling:

```ts
import { SessionRetry } from "@/session/retry"
import { SessionStatus } from "@/session/status"
```

Barrels in multi-sibling directories force every import through the barrel to
evaluate every sibling, which defeats tree-shaking and slows module load.

# opencode Effect rules

Use these rules when writing or migrating Effect code.

See `specs/effect/migration.md` for the compact pattern reference and examples.

## Core

- Use `Effect.gen(function* () { ... })` for composition.
- Use `Effect.fn("Domain.method")` for named/traced effects and `Effect.fnUntraced` for internal helpers.
- `Effect.fn` / `Effect.fnUntraced` accept pipeable operators as extra arguments, so avoid unnecessary outer `.pipe()` wrappers.
- Use `Effect.callback` for callback-based APIs.
- Use `Effect.void` instead of `Effect.succeed(undefined)` or `Effect.succeed(void 0)`.
- Prefer `DateTime.nowAsDate` over `new Date(yield* Clock.currentTimeMillis)` when you need a `Date`.

## Module conventions

- In `src/config`, follow the existing self-export pattern at the top of the file (for example `export * as ConfigAgent from "./agent"`) when adding a new config module.

## Schemas and errors

- Use `Schema.Class` for multi-field data.
- Use branded schemas (`Schema.brand`) for single-value types.
- Use `Schema.TaggedErrorClass` for typed errors.
- Use `Schema.Defect` instead of `unknown` for defect-like causes.
- In `Effect.gen` / `Effect.fn`, prefer `yield* new MyError(...)` over `yield* Effect.fail(new MyError(...))` for direct early-failure branches.

## Runtime vs InstanceState

- Use `makeRuntime` (from `src/effect/run-service.ts`) for all services. It returns `{ runPromise, runFork, runCallback }` backed by a shared `memoMap` that deduplicates layers.
- Use `InstanceState` (from `src/effect/instance-state.ts`) for per-directory or per-project state that needs per-instance cleanup. It uses `ScopedCache` keyed by directory — each open project gets its own state, automatically cleaned up on disposal.
- If two open directories should not share one copy of the service, it needs `InstanceState`.
- Do the work directly in the `InstanceState.make` closure — `ScopedCache` handles run-once semantics. Don't add fibers, `ensure()` callbacks, or `started` flags on top.
- Use `Effect.addFinalizer` or `Effect.acquireRelease` inside the `InstanceState.make` closure for cleanup (subscriptions, process teardown, etc.).
- Use `Effect.forkScoped` inside the closure for background stream consumers — the fiber is interrupted when the instance is disposed.
- To make a service's `init()` non-blocking, fork `InstanceState.get(state)` at the `init()` call site (e.g. `Effect.forkIn(scope)`), not by forking work inside the `InstanceState.make` closure. Forking inside the closure leaves state incomplete for other methods that read it.
- `src/project/bootstrap.ts` already wraps every service `init()` in `Effect.forkDetach`, so `init()` is fire-and-forget in production. Keep `init()` methods synchronous internally; the caller controls concurrency.

## Effect v4 beta API

- `Effect.fork` and `Effect.forkDaemon` do not exist. Use `Effect.forkIn(scope)` to fork a fiber into a specific scope.

## Preferred Effect services

- In effectified services, prefer yielding existing Effect services over dropping down to ad hoc platform APIs.
- Prefer `FileSystem.FileSystem` instead of raw `fs/promises` for effectful file I/O.
- Prefer `ChildProcessSpawner.ChildProcessSpawner` with `ChildProcess.make(...)` instead of custom process wrappers.
- Prefer `HttpClient.HttpClient` instead of raw `fetch`.
- Prefer `Path.Path`, `Config`, `Clock`, and `DateTime` when those concerns are already inside Effect code.
- For background loops or scheduled tasks, use `Effect.repeat` or `Effect.schedule` with `Effect.forkScoped` in the layer definition.

## Effect.cached for deduplication

Use `Effect.cached` when multiple concurrent callers should share a single in-flight computation rather than storing `Fiber | undefined` or `Promise | undefined` manually. See `specs/effect/migration.md` for the full pattern.

## Callback boundaries

Use `EffectBridge` for native or external callbacks (`@parcel/watcher`, `node-pty`, native `fs.watch`, plugin callbacks, etc.) that need to re-enter Effect services with instance/workspace context.

Plain async code should pass explicit context or stay inside an Effect fiber; do not add ambient instance context shims.

## Loginom tools and ChatGPT compatibility

Профиль `loginom-dashboard` задаётся на всю сессию её реальным каталогом `<Global.Path.data>/dashboards/*/work` в `src/product/dashboard-session.ts`, без переходов в другие профили. Десять инструментов: `read`, `glob`, `grep`, `edit`, `write`, `apply_patch`, `skill`, `dashboard_draft`, `dashboard_publish`, `dashboard_delete`. Нет `bash`, внешних MCP, субзадач и инструментов Loginom; обычный model-turn dashboard не захватывает Host Loginom. Builtin `dashboard_publish` берёт и освобождает короткий lease отдельно для чтения версии и подтверждённой записи через закрытые методы хоста; во время `ctx.ask` lease не удерживается. `assertExternalDirectoryEffect` проверяет реальные пути даже внутри git: чтение только в `work/`, запись только в `work/src/`, включая предка новой цели и назначение переноса; запись в символьную ссылку запрещена. `external_directory` отклоняется без вопроса. В dashboard-каталогах обычные Format/LSP отключены на общей границе InstanceState: модельный src не должен запускать внешние анализаторы с правами backend.

Standalone `loginom-ai-agent-cli run --dashboard <ID> "<текст>"` забирает снимок с настроенного стенда профиля CLI и запускает сессию в `work/`; несовместим с `--dir`, `--attach`, `--continue`, `--session`, `--fork`, `--command`. Без `--auto` запрос публикации отклоняется. [Порядок M4](../../docs/testing/loginom-ai-agent/dashboard-m4.md).

В профиле `loginom-dashboard` инструмент `dashboard_publish` всегда запрашивает разовое подтверждение с именем узла и путём пакета. Правило профиля применяется последним в `SessionTools.resolve`. Автоответ сессии и папки на публикацию не действует. `pending` не означает готовность, неизвестная запись не повторяется; конфликт требует нового разового согласия. Откат — ручное удаление файла публикации в Studio, без изменения `.lgp`.

Встроенный `dashboard_delete` использует привязку текущего чата и отдельные закрытые операции Host для чтения и удаления. Явный запрет для узла или пакета действует до запроса. Desktop запрашивает разовое согласие даже при автоответах чата или папки. Обычный CLI принимает показанную фразу `Удалить <одноразовый код>` с Enter в управляющем терминале после предупреждения. Автоматические разрешения, перенаправленный ввод, EOF и прерывание согласия не дают. Отказ от повторного согласия сохраняет в истории число уже удалённых версий. Неудачное удаление даёт CLI код 1. Успех завершает текущий ход после записи результата. Идентификатор черновика в служебной привязке и metadata чата сохраняется при обновлении снимка. После удаления и пересоздания старые чаты сохраняют историю и отклоняют новые команды. Запись перепроверяет рабочую папку, привязку и путь под блокировкой снимка непосредственно перед изменением.

- `src/session/tools.ts` admits host-owned `loginom_` tools. Keep host credentials/context tokens out of model parameters and preserve original-user attachment admission; see [host contracts](../loginom-host/AGENTS.md).
- `src/provider/transform.ts` adapts provider-facing JSON Schema. OpenAI rejects structured array/object values inside enums: retain usable types/items and describe allowed structured values while leaving original Dock execution validation intact. Do not infer every nonnumeric const as string.
- Run `bun test test/provider/transform.test.ts` and `bun typecheck` here after schema changes. Real installed ChatGPT acceptance uses desktop `test/loginom/chatgpt-schema.mjs`, all actual Dock tools and an isolated profile; do not expose OAuth data.
- OAuth errors in `src/plugin/openai/codex.ts` expose only status and allowlisted error codes. Model and OAuth traffic use the system proxy translation from `docs/superpowers/specs/2026-09-23-system-proxy-v2.md`. Node WebSockets for OpenAI Responses must pass `HttpsProxyAgent` because `ws` ignores proxy environment variables.
- See [schema acceptance report](../../docs/testing/loginom-ai-agent/reports/2026-09-17-schema/report.md) and [proxy acceptance](../../docs/testing/loginom-ai-agent/reports/2026-09-17-proxy/report.md).

- Preserve typed permission rejection as tool-state `metadata.permissionDenied` before provider serialization. Standalone noninteractive run must return 1 for this marker even without `permission.asked`; explicit auto-approval never overrides a policy deny.

- Loginom MCP `isError` must become a tool error, matching ordinary MCP catalog behavior. Preserve the bounded error text and generation/isError metadata; do not record it as a successful completed tool part.
- When backend truncation omits an oversized Loginom receipt, preserve its control summary (status, error, node, execution and next_step) and explicitly mark table data omitted. Keep the complete original in local tool-output storage; do not present a cropped exact table as complete or suggest repeating mutations merely to recover omitted text.

- Loginom acquire/catalog/attachment-admission failures must reach the model with the preparation stage and an allowlisted Host error code. Do not advertise availability after a failed preparation or claim that a chat attachment was admitted/uploaded. Retry preparation at the ordinary subsequent turn boundary; never synthesize attachment authorization or expose raw credential-bearing errors.

- Standalone `run` always checks strict recovery before the model (exit 4). Only explicit `--command loginom-automation` requires an API key (exit 2) and awaits the actual Help catalog (exit 1 on connection failure); local startup acknowledgement alone is insufficient. Ordinary requests can reach the model without Loginom configuration or readiness. SIGINT during the Help wait returns 130 only after confirmed Host cleanup and profile release. TUI without setup retains the shared interactive wizard and can continue an ordinary chat. Resume stdin after Clack/readline prompts before starting the TUI. Do not advertise Loginom tools without an active connection.

- Standalone run must evaluate terminal tool outcomes before idle success. Ошибки инструментов `loginom_*` не попадают в `unresolved` и не дают `CLI_TOOL_FAILED`. Код выхода определяют провайдер, разрешения, невалидные вызовы и ошибки остальных инструментов. Для прочих инструментов успех с другими аргументами не снимает прежний отказ. Успех сценария evals считается по наличию `.lgp`: код 0 без пакета — это `no_artifact`.
- Исключение для `read`: один успешный вызов снимает не больше одной, последней по времени нерешённой ошибки «File not found» того же сеанса, каталога и расширения при совпадении остальных аргументов; точный повтор не снимает дополнительно ошибку другого файла.

- Standalone full-file user references are persisted as byte snapshots before Loginom admission; references with URL query/range or fragment remain references and do not authorize whole-file transfer. `util/file-snapshot.ts` supplies bounded regular-file reads for this path and `run --file`, rejects FIFO without waiting for a writer, and detects size/mtime changes during the read. Do not snapshot paths returned by model tools as original user attachments.

- V1 provider turns reload Session and full persisted history once; derive the compacted model window from that same history. `SessionTools.resolve` receives both, makes no eager attachment admission, and captures original byte groups with bound user/message/part ownership and revert boundaries. Exclude overflow replay and `.lgp` by extension, part MIME and data-URL MIME. Deliver these private groups only with scenario calls; all seven Help routes and diagnostics receive none. Host scope remains the authority before runtime/input work. Evaluate installed transition coverage against the frozen plan; source integration alone does not establish that gate.

- `SessionTools.resolve` captures the persisted task/profile for the provider turn and binds that scope on the existing Host run. Docs catalogs and execution require both an approved ID and backend-owned builtin origin. Filter registry definitions before code-mode MCP catalog generation; omit external MCP tools/resources in docs. Initialize `package_docs_run` only in the docs resolver, never in the global registry. Default and docs accept only the seven verified Host Help routes and browser-free diagnostics; automation excludes `task` and `package_docs_run`. Keep `Session.permission` unchanged. Source tests do not establish installed/live acceptance.

- Only the backend-owned `skill` gets the private `Tool.Context.activate` callback. After permission and resource listing succeed, a verified bundled reserved skill may request a pending profile on the existing Host run. Current-turn tools retain their old snapshot. The next provider boundary applies an accepted transition and writes activation into the completed skill part before rebuilding the catalog; request/apply failures retain the previous profile and expose `LOGINOM_SCOPE_DENIED`. Keep Host application and its DB record together under cancellation; a DB write failure must stop the loop. Installed/live transition acceptance remains separate from the source race and Task bypass checks.

- Sample verified bundled skill resources through the local filesystem, excluding SKILL.md and following no symlinks, with at most ten file entries. Loading a shipped skill must not download ripgrep or require system tar/gzip. Ordinary external/project skill listing retains Ripgrep. This resource sample runs after skill permission and before requesting profile activation.

- At profile application, require the completed source skill part to remain inside `TaskScope.visible`, including the fresh Session revert boundary. The same task ID alone is insufficient: a reverted source call must never send Host apply or write an activation grant.

- Bundled reserved slash commands pass a private grant to the internal user-message constructor after public metadata/hooks are sanitized. Store pending on the skill-body text; on the current task's first provider boundary, enforce ordinary `skill` permissions and perform bind/request/apply on the existing Host run before writing `skill_activation`. Rejection/cancellation removes pending without issuing a grant. This internal argument is not an HTTP/SDK field. Product skill commands set `subtask: false`, including when explicitly addressed to `general`; they execute in the original session. CLI command attachments use the same collected original file parts. Installed/live Desktop/TUI/CLI acceptance remains versioned and incomplete until the frozen matrix passes.

- Verified bundled product slash commands preserve shell-expression syntax in their template/arguments as literal text. Do not execute command-template shell expansion before their permission/profile admission. Ordinary configured commands keep their existing shell expansion behavior.

- In backend v1, `product/skill-install.ts` admits local validation and confirmed installation in the ordinary and automation profiles. Publishing binds a fresh once-only request to the prepared content and previous installation. Host owns staging, GitHub retrieval and replacement, while `product/skill-source.ts` checks the existing user-home source at prompt and command-list boundaries. Refresh invalidates only Skill, Command and Agent state for the current instance. A skill slash command delivers literal instructions, user arguments and attachments separately. The external-skill disable flag bypasses scanning and prevents installation.

- `run --command` forwards the same collected `--file` parts through the existing SDK command input as an ordinary prompt. Local `run --file *.lgp`, with or without CLI_ROOT, preserves a regular file's absolute URL and `application/x-loginom-package` without snapshotting bytes. Remote `--attach` keeps client byte-transfer semantics. Prompt normalizes legacy file-URL package MIME; template mentions use the same type. Source subprocess tests cover persisted history through export, not installed product acceptance.

- `session/task-scope.ts` derives task identity and applied profile from the full persisted history, honoring revert, synthetic continuations and compaction replay. Each new genuine user request starts in `default`, including continuation of an old session without activation metadata; internal compaction replay retains its original task. Public prompt/command parts and `chat.message` hooks cannot persist reserved activation/pending/replay metadata. Overflow replay carries the original message ID in text metadata (an ignored synthetic marker for file-only messages); fork remaps these links. Preserve provider-turn snapshots, bundled activation admission and Host scope checks together with this history derivation; history alone cannot enforce tool availability.

- In a non-dashboard chat where loginom-automation was applied in an earlier visible task, `turn-lifecycle.ts` `beforeTurn` carries that grant to a new task that has none, once per task: skill permission, then Host bind(default) → request → apply, then `skill_activation` with the current bundled digest is written on the new message's first text part (an attachment-only message gets an ignored synthetic carrier); any refusal leaves `default` without retry, a DB write failure after apply stops the loop, and chats without that activation are unchanged. While the catalog has `loginom_dock_prepare` but no browser `loginom_dock_*`, `system(tools)` adds one line to start scenario work with prepare and not call Dock tools from history.

- `ToolRegistry` assigns the internal `Tool.Def.origin` from its owned builtin/custom collections and preserves it when constructing the model-specific catalog. Plugin definitions and `tool.definition` hooks cannot assign this provenance. A matching tool ID alone does not establish a builtin implementation; docs allowlists must check origin as well. This field is not a model parameter or a public Protocol change.

- Strip reserved activation/pending/replay keys from ordinary tool metadata, both running updates and completed outputs after `tool.execute.after`; external MCP metadata follows the same rule. Preserve unrelated metadata. Applied task grants must be written separately by the backend only after an accepted Host transition, never copied from tool or plugin output.

- Public `part.update` sanitizes both top-level and tool-state metadata. Fetch the existing part through Session and retain its backend-reserved values; incoming metadata cannot add, replace or erase those values. Ordinary metadata and text edits still work. Do not accept a caller-provided part as the preserved original. This does not change the public schema.

- Persisted subtask parts must pass the current task profile before initialization or child-session creation. Derive that profile from fresh full history and the Session revert boundary; both product profiles reject subtask dispatch even when it bypasses the provider tool catalog. Default-profile subtask behavior remains available.

- A V1 prompt admitted while the previous run releases its Host lease may join that completed run. After successful join, rerun through SessionRunState when the returned assistant belongs to another user message; the new runner must remain registered and cancellable. Runner cancellation must bypass this continuation. The subsequent provider turn derives the new task's default profile from fresh history. This is internal continuation, not a V2 queue or public input field.

- PackageDocs attachment authorization uses owned parts from visible original user messages, honoring Session revert. A compaction replay copy cannot authorize a package when its original is absent; visible originals and their forked copies retain authorization. Ordinary read/external-directory permissions still apply, including explicit denies, before the bundled executor starts.

- V1 compaction budgets ordinary user text separately from each synthetic context part. Attachment previews must not displace user directives or the snapshot references of other attachments.
- Truncated inline `data:text/plain` attachments keep their original URL and filename for Loginom admission, while a content-addressed `tool_attachment_` cache gives Read/Grep access to the full decoded text. Put the cache reference before its preview, publish atomically, refresh mtime on use under the same process-local lock as cleanup, and restore expired caches from original user file-parts before model execution. Use the same URL parser for initial resolution and recovery. Preserve the existing tool-output retention and explicit read permission rules.

- For standalone run, bootstrap owns the SIGINT handler through profile release. The shared cancellation signal survives startup/import boundaries; stdin admission and provider dispatch check it before starting work. Command-specific interruption still aborts active sessions. Repeated signals must not force an exit during acknowledged host cleanup, and failed cleanup must still retain the guard.

- Standalone native builds can select exactly one `--target=linux-x64`, `--target=darwin-arm64` or `--target=win32-x64`; do not combine with --single/--baseline. Cross-compilation requires matching optional native build packages from the existing lockfile. A produced PE/Mach-O binary alone is not a complete Loginom resource distribution or native runtime acceptance.

- Windows profile admission calls `profile-windows.ts` before creating `.writer`: empty directories get a protected current-user ACL; existing descendants require current-user ownership/full access and reject other ACEs or reparse points. Existing profile permissions are never recursively repaired. Native PowerShell/NTFS acceptance remains pending; Linux tests prove only platform rejection and unchanged Linux admission.

- POSIX profile admission rejects a root or primary storage directory owned by another UID or accessible to group/others. Root is checked before guard creation; storage is checked before backend admission. Do not silently chmod an existing shared profile. This checks Unix mode bits, not extended ACLs or concurrent same-UID replacement.
