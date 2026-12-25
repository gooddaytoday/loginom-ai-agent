import type { SkillCard } from "@loginom-ai-agent/loginom-agent/own-skills"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { usePlugin, type IconName } from "@opencode/plugin/gui"
import { Checkbox } from "@opencode/ui/checkbox"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createSignal, For, Show } from "solid-js"
import type definition from "./index"
import {
  catalogItems,
  dashboardAction,
  isReady,
  kinds,
  stageDEntriesEnabled,
  tabs,
  tiers,
  type Kind,
  type Tab,
  type Tier,
} from "./catalog"
import { catalogFilters, type CatalogOperation, type SkillAction } from "./catalog-machine"
import { useCatalogProfile } from "./catalog-profile"
import { packageRequest } from "./composer"
import { MessageRequests, PackagePicker } from "./contract"
import { isRepeat } from "./conversation-skill-repeat"

const chip =
  "rounded-lg border border-transparent px-2.5 py-1.5 text-[13px] leading-[18px] font-medium text-v2-text-text-muted hover:text-v2-text-text-base aria-pressed:border-v2-state-border-danger aria-pressed:bg-v2-state-bg-danger aria-pressed:text-v2-text-text-accent"

const section =
  "-mb-px border-b-2 border-transparent px-0.5 pt-1 pb-3 text-[14px] leading-5 font-medium text-v2-text-text-muted hover:text-v2-text-text-base aria-pressed:border-v2-text-text-accent aria-pressed:text-v2-text-text-accent"

const card =
  "flex min-w-0 flex-col gap-3 rounded-xl border border-v2-border-border-base bg-v2-background-bg-button-neutral p-4"

const tag =
  "rounded-md border border-v2-border-border-base px-2 py-1 text-[13px] leading-4 font-medium text-v2-text-text-muted"

/** Icon and tint of an entry: a color names what the entry does, so cards differ at a glance. */
const marks: Record<(typeof catalogItems)[number]["id"], { icon: IconName; color: string }> = {
  "loginom-automation": { icon: "branch", color: "--v2-state-fg-success" },
  "loginom-dashboard": { icon: "window-analytics", color: "--v2-state-fg-warning" },
  "package-review": { icon: "shield", color: "--v2-state-fg-info" },
  "workflow-refactor": { icon: "edit", color: "--v2-agent-writer-solid" },
  "package-improve": { icon: "sliders", color: "--v2-state-fg-success" },
  "regression-studio": { icon: "circle-check", color: "--v2-state-fg-info" },
  "scenario-tournament": { icon: "split", color: "--v2-state-fg-warning" },
  "migration-bridge": { icon: "code", color: "--v2-agent-writer-solid" },
  "data-enrichment": { icon: "link", color: "--v2-text-text-accent" },
}

function Mark(props: { icon: IconName; color: string; large?: boolean }) {
  return (
    <span
      class="grid shrink-0 place-items-center bg-[color-mix(in_srgb,var(--mark)_12%,transparent)] text-[color:var(--mark)]"
      classList={{ "size-11 rounded-xl": props.large, "size-10 rounded-[10px]": !props.large }}
      style={{ "--mark": `var(${props.color})` }}
    >
      <Icon name={props.icon} size={props.large ? "large" : "normal"} />
    </span>
  )
}

type Copy = {
  title: string
  description: string
  can: string
  cannot: string
  compatibility: string
}

export function CatalogDetail(props: {
  tier: Exclude<Tier, "own">
  kind: Kind
  author?: string
  copy: Copy
  close: () => void
  /** The ways to start, the main one last. Without them, one button named after the kind. */
  starts?: readonly { label: string; run: () => void }[]
  use: () => void
}) {
  const { t, ui } = usePlugin<typeof definition>()
  const [acknowledged, setAcknowledged] = createSignal(false)
  const mayUse = () => props.tier !== "community" || acknowledged()

  return (
    <ui.Dialog
      title={props.copy.title}
      description={props.copy.description}
      footer={
        <>
          <ui.Button onClick={props.close}>{t("catalog.close")}</ui.Button>
          <For each={props.starts ?? [{ label: t(`catalog.use.${props.kind}`), run: props.use }]}>
            {(start, index) => (
              <ui.Button
                variant={index() === (props.starts?.length ?? 1) - 1 ? "contrast" : "neutral"}
                disabled={!mayUse()}
                onClick={() => mayUse() && start.run()}
              >
                {start.label}
              </ui.Button>
            )}
          </For>
        </>
      }
    >
      <div class="flex flex-col gap-4 text-sm leading-5">
        <section>
          <h3 class="font-medium">{t("catalog.how")}</h3>
          <p>{t(`catalog.explain.${props.kind}`)}</p>
        </section>
        <section>
          <h3 class="font-medium">{t("catalog.who")}</h3>
          <p>{props.author ?? t(`catalog.tier.${props.tier}`)}</p>
          <p>{t(`catalog.trust.${props.tier}`)}</p>
        </section>
        <section>
          <h3 class="font-medium">{t("catalog.permissions")}</h3>
          <dl class="grid gap-3 sm:grid-cols-2">
            <div>
              <dt class="font-medium">{t("catalog.can")}</dt>
              <dd>{props.copy.can}</dd>
            </div>
            <div>
              <dt class="font-medium">{t("catalog.cannot")}</dt>
              <dd>{props.copy.cannot}</dd>
            </div>
          </dl>
        </section>
        <section>
          <h3 class="font-medium">{t("catalog.compatibility")}</h3>
          <p>{props.copy.compatibility}</p>
          <p class="text-v2-text-text-muted">{t("catalog.noEvidence")}</p>
        </section>
        <Show when={props.tier === "community"}>
          <Checkbox appearance="compact" checked={acknowledged()} onChange={setAcknowledged}>
            {t("catalog.acknowledge")}
          </Checkbox>
        </Show>
      </div>
    </ui.Dialog>
  )
}

export default function CatalogPage() {
  const ctx = usePlugin<typeof definition>()
  const { t, ui } = ctx
  const router = builtinContext(ctx).router
  const picker = ctx.use(PackagePicker)
  const requests = ctx.use(MessageRequests)
  const profile = useCatalogProfile()
  const mine = new URLSearchParams(router.path().split("?")[1]).get("tab") === "mine"
  const [filters, setFilters] = createSignal(catalogFilters(mine ? "mine" : "catalog"))
  const [operation, setOperation] = createSignal<CatalogOperation>({ type: "idle" })
  const tab = () => filters().tab
  const kind = () => filters().kind
  const tier = () => filters().tier
  const query = () => filters().query
  const setTier = (tier?: Tier) => setFilters({ ...filters(), tier })
  const setKind = (kind?: Kind) => setFilters({ ...filters(), kind })
  const setQuery = (query: string) => setFilters({ ...filters(), query })

  const stageD = stageDEntriesEnabled()

  // Upcoming entries are not listed: a card appears when it can be started.
  const entries = catalogItems.filter(isReady).filter((item) => stageD || item.installed)
  const listedKinds = kinds.filter((kind) => entries.some((item) => item.kind === kind))

  const source = createMemo(() => {
    if (tab() === "mine") return []

    if (tab() === "installed") return entries.filter((item) => item.installed)

    return entries
  })

  const items = createMemo(() => {
    const search = query().trim().toLocaleLowerCase()

    return source().filter((item) => {
      if (tier() && item.tier !== tier()) return false

      if (kind() && item.kind !== kind()) return false

      return [t(`catalog.item.${item.id}.title`), t(`catalog.item.${item.id}.description`), item.id].some((value) =>
        value.toLocaleLowerCase().includes(search),
      )
    })
  })

  const own = createMemo(() => {
    const search = query().trim().toLocaleLowerCase()

    if ((tier() && tier() !== "own") || (kind() && kind() !== "skill")) return []

    return (profile.inventory()?.skills ?? []).filter(
      (skill) =>
        (tab() !== "installed" || (skill.status === "enabled" && !skill.blocked)) &&
        [skill.name, skill.description].some((value) => value.toLocaleLowerCase().includes(search)),
    )
  })

  // Search and filters help only in a long list, counted before any of them narrows it.
  const long = () => source().length + (profile.inventory()?.skills.length ?? 0) >= 8
  const reset = () => setFilters(catalogFilters(tab()))

  const selectTab = (next: Tab) => {
    if (next !== tab()) setFilters(catalogFilters(next))
  }

  async function change(skill: SkillCard, action: SkillAction, accept: boolean) {
    if (operation().type === "pending") return
    const server = profile.server()
    setOperation({ type: "pending", id: skill.id })

    try {
      const updated = await profile.request(server, ({ rpc, options }) =>
        rpc.use({ id: skill.id, action, accept }, options),
      )

      if (profile.signal.aborted) return
      await profile.refresh()

      if (profile.signal.aborted) return
      setOperation({ type: "idle" })

      if (action === "try") profile.trySkill(server, updated)
    } catch {
      if (!profile.signal.aborted) setOperation({ type: "failed", id: skill.id })
    }
  }

  function useSkill(skill: SkillCard, action: SkillAction) {
    if (skill.origin !== "file" || skill.accepted || action === "disable") {
      void change(skill, action, false)

      return
    }

    ctx.dialogs.open((dialog) => (
      <ui.Dialog
        title={skill.name}
        description={t("catalog.own.importNotice")}
        footer={
          <>
            <ui.Button onClick={dialog.close}>{t("catalog.close")}</ui.Button>
            <ui.Button
              variant="contrast"
              onClick={() => {
                dialog.close()
                void change(skill, action, true)
              }}
            >
              {t("catalog.own.accept")}
            </ui.Button>
          </>
        }
      >
        <p class="text-sm">{t("catalog.own.consent")}</p>
      </ui.Dialog>
    ))
  }

  // A dashboard needs its subject first: without one the agent could only ask for it.
  const dashboardStarts = (close: () => void) => [
    {
      label: t("catalog.dashboard.file"),
      run() {
        close()
        ctx.layout.draft({ prompt: "" })
      },
    },
    {
      label: t("catalog.dashboard.package"),
      run() {
        close()
        const live = picker()
        if (live.status !== "active") return
        live.value.open({
          id: dashboardAction.id,
          title: t(dashboardAction.packageLabel),
          run(input) {
            const request = input.kind === "loginom" && packageRequest(ctx, dashboardAction.id, input)
            const sender = requests()
            if (!request || sender.status !== "active") return
            sender.value.send(request)
            builtinContext(ctx).layout.draft({ server: request.server, prompt: "" })
          },
        })
      },
    },
  ]

  const open = (item: (typeof entries)[number]) => {
    ctx.dialogs.open((dialog) => (
      <CatalogDetail
        tier={item.tier}
        kind={item.kind}
        copy={{
          title: t(`catalog.item.${item.id}.title`),
          description: t(`catalog.item.${item.id}.description`),
          can: t(`catalog.item.${item.id}.can`),
          cannot: t(`catalog.item.${item.id}.cannot`),
          compatibility: t(`catalog.item.${item.id}.compatibility`),
        }}
        close={dialog.close}
        starts={item.id === dashboardAction.id ? dashboardStarts(dialog.close) : undefined}
        use={() => {
          if (item.id === dashboardAction.id) return
          dialog.close()

          const prompt = t(`catalog.item.${item.id}.draft`)

          if (item.id === "package-review" || item.id === "workflow-refactor") {
            builtinContext(ctx).layout.draft({ prompt, skill: { id: item.id, name: item.id } })

            return
          }

          ctx.layout.draft({ prompt })
        }}
      />
    ))
  }

  return (
    <div class="min-h-0 flex-1 overflow-y-auto">
      <section class="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8">
        <header class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex flex-col gap-2">
            <h1 class="flex items-center gap-3 text-[32px] leading-10 font-[700] text-v2-text-text-base">
              <Mark icon="cube" color="--v2-text-text-accent" large />
              {t("catalog.title")}
            </h1>
            <p class="text-[15px] leading-6 text-v2-text-text-muted">{t("catalog.description")}</p>
          </div>
          <ui.Button icon="plus" onClick={() => router.openPage("new-skill")}>
            {t("catalog.create")}
          </ui.Button>
        </header>

        <div
          role="group"
          aria-label={t("catalog.sections")}
          class="flex flex-wrap gap-6 border-b border-v2-border-border-base"
        >
          <For each={tabs}>
            {(value) => (
              <button type="button" class={section} aria-pressed={tab() === value} onClick={() => selectTab(value)}>
                {t(`catalog.tab.${value}`)}
              </button>
            )}
          </For>
        </div>

        <div class="flex flex-col gap-3">
          <Show when={long()}>
            <input
              type="search"
            class="w-full max-w-[380px] rounded-lg border border-v2-border-border-base bg-v2-background-bg-button-neutral px-3 py-2 text-sm"
            aria-label={t("catalog.search")}
            placeholder={t("catalog.searchPlaceholder")}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            />
          </Show>
          <Show when={long() && tab() !== "mine"}>
          <div role="group" aria-label={t("catalog.who")} class="flex flex-wrap items-center gap-2">
            <span class="w-28 text-[13px] font-medium">{t("catalog.who")}</span>
            <button type="button" class={chip} aria-pressed={!tier()} onClick={() => setTier(undefined)}>
              {t("catalog.all")}
            </button>
            <For each={tiers}>
              {(value) => (
                <button type="button" class={chip} aria-pressed={tier() === value} onClick={() => setTier(value)}>
                  {t(`catalog.tier.${value}`)}
                </button>
              )}
            </For>
          </div>
          <div role="group" aria-label={t("catalog.type")} class="flex flex-wrap items-center gap-2">
            <span class="w-28 text-[13px] font-medium">{t("catalog.type")}</span>
            <button type="button" class={chip} aria-pressed={!kind()} onClick={() => setKind(undefined)}>
              {t("catalog.all")}
            </button>
            <For each={listedKinds}>
              {(value) => (
                <button type="button" class={chip} aria-pressed={kind() === value} onClick={() => setKind(value)}>
                  {t(`catalog.types.${value}`)}
                </button>
              )}
            </For>
          </div>
          <p class="text-xs leading-5 text-v2-text-text-muted">{t("catalog.legend")}</p>
          </Show>
          <Show when={kind()}>
            {(value) => <p class="text-sm text-v2-text-text-muted">{t(`catalog.explain.${value()}`)}</p>}
          </Show>
        </div>

        <Show
          when={items().length + own().length > 0}
          fallback={
            <div class="flex flex-col items-center gap-3 rounded-lg border border-v2-border-border-muted p-6 text-center">
              <p role="status">
                {t(
                  tab() === "mine" && profile.loading()
                    ? "catalog.own.reading"
                    : tab() === "mine" && !profile.inventory()
                      ? "catalog.own.unavailable"
                      : tier() || kind() || query().trim()
                        ? "catalog.noResults"
                        : "catalog.empty",
                )}
              </p>
              <Show when={tier() || kind() || query().trim()}>
                <ui.Button onClick={reset}>{t("catalog.reset")}</ui.Button>
              </Show>
            </div>
          }
        >
          <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            <For each={items()}>
              {(item) => (
                <article class={card}>
                  <div class="flex items-center gap-2">
                    <Mark {...marks[item.id]} />
                    <span class={tag}>{t(`catalog.kind.${item.kind}`)}</span>
                  </div>
                  <h2 class="text-[16px] leading-6 font-[700] text-v2-text-text-base">
                    {t(`catalog.item.${item.id}.title`)}
                  </h2>
                  <p class="flex-1 text-sm leading-5 text-v2-text-text-muted">
                    {t(`catalog.item.${item.id}.description`)}
                  </p>
                  <div class="flex flex-wrap items-center gap-2">
                    <ui.Button onClick={() => open(item)}>
                      {t(`catalog.use.${item.kind}`)}
                    </ui.Button>
                  </div>
                </article>
              )}
            </For>
            <For each={own()}>
              {(skill) => (
                <article class={`${card} break-words`}>
                  <div class="flex items-center gap-2">
                    <Mark icon={isRepeat(skill) ? "reset" : "file-document"} color="--v2-text-text-muted" />
                    <span class={tag}>{t(isRepeat(skill) ? "rerun.kind" : "catalog.kind.skill")}</span>
                  </div>
                  <h2 class="text-[16px] leading-6 font-[700] text-v2-text-text-base">{skill.name}</h2>
                  <p class="flex-1 text-sm leading-5 text-v2-text-text-muted">{skill.description}</p>
                  {/* Only what the buttons do not already say. */}
                  <Show when={skill.blocked || skill.origin === "file"}>
                    <div class="flex flex-wrap gap-2 text-xs">
                      <Show when={skill.blocked}>
                        <span class="rounded-md bg-v2-background-bg-layer-02 px-2 py-1">
                          {t("catalog.own.status.blocked")}
                        </span>
                      </Show>
                      <Show when={skill.origin === "file"}>
                        <span class="rounded-md bg-v2-background-bg-layer-02 px-2 py-1">
                          {t("catalog.own.unverified")}
                        </span>
                      </Show>
                    </div>
                  </Show>
                  <div class="flex flex-wrap items-center gap-2">
                    <ui.Button
                      disabled={operation().type === "pending" || skill.blocked}
                      onClick={() => useSkill(skill, "try")}
                    >
                      {t(isRepeat(skill) ? "rerun.use" : "catalog.own.try")}
                    </ui.Button>
                    <ui.Button
                      disabled={operation().type === "pending" || (skill.blocked && skill.status !== "enabled")}
                      onClick={() => useSkill(skill, skill.status === "enabled" ? "disable" : "enable")}
                    >
                      {t(skill.status === "enabled" ? "catalog.own.disable" : "catalog.own.enable")}
                    </ui.Button>
                  </div>
                  <Show
                    when={(() => {
                      const state = operation()

                      return state.type === "failed" && state.id === skill.id
                    })()}
                  >
                    <p role="alert" class="text-sm">
                      {t("catalog.own.actionFailed")}
                    </p>
                  </Show>
                </article>
              )}
            </For>
          </div>
        </Show>
      </section>
    </div>
  )
}
