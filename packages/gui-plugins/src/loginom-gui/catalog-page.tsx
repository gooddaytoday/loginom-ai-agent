import type { HubCard, HubHistoryEntry, HubInstallation } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { SensitiveSkillExport, type SkillCard } from "@loginom-ai-agent/loginom-agent/own-skills"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { usePlugin } from "@opencode/plugin/gui"
import { Checkbox } from "@opencode/ui/checkbox"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import type definition from "./index"
import { catalogItems, checkAction, isReady, kinds, stageDEntriesEnabled, tabs, tiers, type Kind, type Tab, type Tier } from "./catalog"
import { catalogFilters, type CatalogOperation, type SkillAction } from "./catalog-machine"
import { useCatalogProfile } from "./catalog-profile"
import { HubConfirm } from "./hub-confirm"
import { HubDetail } from "./hub-detail"
import { HubScenario } from "./hub-scenario"
import type { RemotePackageSelection } from "./contract"
import { HubImportDialog } from "./hub-import/dialog"
import { bundleDate, expiresSoon } from "./hub-import/machine"

const chip =
  "rounded-md border border-v2-border-border-muted px-2.5 py-1.5 text-sm hover:bg-v2-background-bg-layer-02 aria-pressed:bg-v2-background-bg-layer-02 aria-pressed:font-semibold"

type CatalogItem = (typeof catalogItems)[number] | HubCard

const skillOriginLabels = {
  scratch: "catalog.kind.skill",
  file: "catalog.own.file",
  conversation: "conversationSkill.source",
} as const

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
          <ui.Button variant="contrast" disabled={!mayUse()} onClick={() => mayUse() && props.use()}>
            {t(`catalog.use.${props.kind}`)}
          </ui.Button>
        </>
      }
    >
      <div class="flex flex-col gap-4 text-sm leading-5">
        <section>
          <h3 class="font-semibold">{t("catalog.how")}</h3>
          <p>{t(`catalog.explain.${props.kind}`)}</p>
        </section>
        <section>
          <h3 class="font-semibold">{t("catalog.who")}</h3>
          <p>{props.author ?? t(`catalog.tier.${props.tier}`)}</p>
          <p>{t(`catalog.trust.${props.tier}`)}</p>
        </section>
        <section>
          <h3 class="font-semibold">{t("catalog.permissions")}</h3>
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
          <h3 class="font-semibold">{t("catalog.compatibility")}</h3>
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

function keepCheckedRestores(entries: readonly HubHistoryEntry[], checked: readonly HubHistoryEntry[]) {
  const previous = new Map(checked.map((entry) => [entry.id, entry.canRevert]))
  const changed = new Set<string>()

  for (const entry of entries) {
    const card = entry.after ?? entry.before

    if (card && !previous.has(entry.id)) changed.add(card.id)
  }

  // Journal changes append an event. Keep the last signed verdict for untouched skills.
  return entries.map((entry) =>
    entry.before && previous.get(entry.id) && !changed.has(entry.before.id) ? { ...entry, canRevert: true } : entry,
  )
}

export default function CatalogPage(props: { openPackage: (selection: RemotePackageSelection) => void }) {
  const ctx = usePlugin<typeof definition>()
  const { t, ui } = ctx
  const router = builtinContext(ctx).router
  const profile = useCatalogProfile()
  const favorites = ctx.stores.catalogFavorites
  const mine = new URLSearchParams(router.path().split("?")[1]).get("tab") === "mine"
  const [filters, setFilters] = createSignal(catalogFilters(mine ? "mine" : "catalog"))
  const [operation, setOperation] = createSignal<CatalogOperation>({ type: "idle" })
  const tab = () => filters().tab

  const historySource = createMemo(() => {
    const server = tab() === "history" && profile.server()

    return server ? { server, client: server.client } : undefined
  })

  type HistorySource = NonNullable<ReturnType<typeof historySource>>

  type HistorySnapshot = { current: HistorySource; result: { events: readonly HubHistoryEntry[] } | undefined }

  const [history, historyActions] = createResource<HistorySnapshot, HistorySource, "local">(
    historySource,
    async (current, { refetching, value }) => {
      const localOnly = refetching === "local"

      const result = await profile.requestHub(current.server, ({ rpc, options }) =>
        rpc.history(localOnly ? { localOnly: true } : {}, options),
      ).catch(() => undefined)

      const previous = value?.current === current ? value.result : undefined

      return {
        current,
        result: localOnly && result && previous
          ? { events: keepCheckedRestores(result.events, previous.events) }
          : result,
      }
    },
  )

  const historySnapshot = () =>
    (history.state === "ready" || history.state === "refreshing") && history.latest?.current === historySource()
      ? history.latest.result
      : undefined

  const kind = () => filters().kind
  const tier = () => filters().tier
  const query = () => filters().query
  const setTier = (tier?: Tier) => setFilters({ ...filters(), tier })
  const setKind = (kind?: Kind) => setFilters({ ...filters(), kind })
  const setQuery = (query: string) => setFilters({ ...filters(), query })

  const stageD = stageDEntriesEnabled()

  const entries = stageD
    ? catalogItems
    : catalogItems.filter((item) => item.installed || item.kind === "connection")

  const copy = (item: (typeof catalogItems)[number]) => ({
    title: t(`catalog.item.${item.id}.title`),
    description: t(`catalog.item.${item.id}.description`),
    can: t(`catalog.item.${item.id}.can`),
    cannot: t(`catalog.item.${item.id}.cannot`),
    compatibility: t(`catalog.item.${item.id}.compatibility`),
  })

  const hubCards = () => {
    const hub = profile.hub()

    return hub?.status === "ready" ? hub.cards : []
  }

  const hubInstallations = () => profile.installed()?.skills ?? []

  const installationFor = (item: HubCard) => hubInstallations().find(
    ({ card }) => card.id === item.id && card.tier === item.tier && card.version === item.version,
  )

  const hubUpdates = createMemo(() => {
    const hub = profile.hub()

    if (hub?.status !== "ready") return []
    const installedIDs = new Set(hubInstallations().map(({ card }) => card.id))

    return (hub.updates ?? []).filter(({ id }) => installedIDs.has(id))
  })

  const isUpdate = ({ id, version, tier }: HubCard) => hubUpdates().some(
    (card) => card.id === id && card.version === version && card.tier === tier,
  )

  const source = createMemo<readonly CatalogItem[]>(() => {
    if (tab() === "mine" || tab() === "history") return []

    if (tab() === "updates") return hubUpdates()

    if (tab() === "installed")
      return [...entries.filter((item) => item.installed), ...hubInstallations().map(({ card }) => card)]

    return [...entries, ...hubCards()]
  })

  const favoriteID = (item: CatalogItem) => "publisher" in item ? `hub.${item.id}` : item.id
  const isFavorite = (item: CatalogItem) => favorites.value.ids.includes(favoriteID(item))

  const toggleFavorite = (item: CatalogItem) => {
    const id = favoriteID(item)
    favorites.update((draft) => {
      draft.ids = draft.ids.includes(id) ? draft.ids.filter((entry) => entry !== id) : [...draft.ids, id]
    })
  }

  const hubStatus = () => {
    if (profile.hubLoading()) return "loading"
    const status = profile.hub()?.status

    return status === "ready" ? undefined : status
  }

  const items = createMemo(() => {
    const search = query().trim().toLocaleLowerCase()

    return source().filter((item) => {
      if (tier() && item.tier !== tier()) return false

      if (kind() && item.kind !== kind()) return false

      const terms = "publisher" in item
        ? [item.title, item.summary, item.description, item.publisher]
        : [copy(item).title, copy(item).description]

      return [...terms, item.id].some((value) => value.toLocaleLowerCase().includes(search))
    })
  })

  const own = createMemo(() => {
    const search = query().trim().toLocaleLowerCase()

    if (tab() === "updates" || tab() === "history") return []

    if ((tier() && tier() !== "own") || (kind() && kind() !== "skill")) return []

    return (profile.inventory()?.skills ?? []).filter(
      (skill) =>
        (tab() !== "installed" || (skill.status === "enabled" && !skill.blocked)) &&
        [skill.name, skill.description].some((value) => value.toLocaleLowerCase().includes(search)),
    )
  })

  const reset = () => setFilters(catalogFilters(tab()))

  const selectTab = (next: Tab) => {
    if (next === tab()) return
    setFilters(catalogFilters(next))

    if (next === "updates") void profile.refreshHub()
  }

  async function perform(skill: SkillCard, run: (server: ReturnType<typeof profile.server>) => Promise<void>) {
    if (operation().type === "pending") return
    const server = profile.server()
    setOperation({ type: "pending", id: skill.id })

    try {
      await run(server)
      if (!profile.signal.aborted) setOperation({ type: "idle" })
    } catch (error) {
      if (profile.signal.aborted) return

      setOperation(
        SensitiveSkillExport(error)
          ? { type: "export-blocked", id: skill.id, locations: error.data.locations }
          : { type: "failed", id: skill.id },
      )
    }
  }

  function change(skill: SkillCard, action: SkillAction, accept: boolean) {
    return perform(skill, async (server) => {
      const updated = await profile.request(server, ({ rpc, options }) =>
        rpc.use({ id: skill.id, action, accept }, options),
      )
      if (profile.signal.aborted) return
      await profile.refresh()
      if (action === "try") profile.trySkill(server, updated)
    })
  }

  function remove(skill: SkillCard) {
    ctx.dialogs.open((dialog) => (
      <ui.Dialog
        title={t("catalog.own.removeTitle", { name: skill.name })}
        description={t("catalog.own.removeDescription")}
        footer={
          <>
            <ui.Button onClick={dialog.close}>{t("catalog.own.cancel")}</ui.Button>
            <ui.Button
              variant="danger"
              onClick={() => {
                dialog.close()
                void perform(skill, async (server) => {
                  await profile.request(server, ({ rpc, options }) => rpc.remove({ id: skill.id }, options))
                  if (!profile.signal.aborted) await profile.refresh()
                })
              }}
            >
              {t("catalog.own.remove")}
            </ui.Button>
          </>
        }
      />
    ))
  }

  function saveFile(skill: SkillCard) {
    return perform(skill, async (server) => {
      const { content, name } = await profile.request(server, ({ rpc, options }) =>
        rpc.export({ id: skill.id }, options),
      )
      if (profile.signal.aborted || server !== profile.server()) return
      const blob = new Blob([Uint8Array.fromBase64(content)], { type: "application/zip" })
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = `${name.replace(/[\\/:*?"<>|]/g, " ").trim() || "skill"}.loginom-skill`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    })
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

  const openImport = () => {
    const server = profile.server()

    ctx.dialogs.open((dialog) => (
      <HubImportDialog
        unconfigured={profile.offline()?.configured === false}
        preview={async (archive, signal) => {
          try {
            return await profile.requestHub(server, ({ rpc, options }) => rpc.previewBundle({ archive }, options), signal)
          } finally {
            void profile.refreshOffline()
          }
        }}
        install={async (ticket, accepted, signal) => {
          try {
            return await profile.requestHub(server, ({ rpc, options }) => rpc.installBundle({ ticket, accepted }, options), signal)
          } finally {
            void profile.refreshInstalled()
          }
        }}
        start={(installation) => {
          dialog.close()
          profile.trySkill(server, { id: installation.skillID, name: installation.card.title }, "hub")
        }}
        showInstalled={() => {
          dialog.close()
          selectTab("installed")
        }}
        close={dialog.close}
      />
    ))
  }

  const refreshLocalHubProfile = (mode?: "local") => {
    void profile.refreshInstalled()

    if (tab() === "history") void historyActions.refetch(mode)
  }

  const refreshHubProfile = () => {
    refreshLocalHubProfile()
    void profile.refreshHub()
  }

  function removeHubSkill(installation: HubInstallation) {
    const server = profile.server()
    const { tier, id, version, title } = installation.card

    ctx.dialogs.open((dialog) => (
      <HubConfirm
        title={t("catalog.hub.removeTitle")}
        description={t("catalog.hub.removeDescription", { name: title })}
        action={t("catalog.hub.remove")}
        close={dialog.close}
        run={async (signal) => {
          try {
            await profile.requestHub(server, ({ rpc, options }) => rpc.remove({ tier, id, version, revision: installation.revision }, options), signal)
          } finally {
            refreshHubProfile()
          }
        }}
      />
    ))
  }

  function revert(entry: HubHistoryEntry) {
    const card = entry.before ?? entry.after

    if (!card || !entry.canRevert) return
    const server = profile.server()

    ctx.dialogs.open((dialog) => (
      <HubConfirm
        title={t("catalog.hub.revertTitle")}
        description={entry.before
          ? t("catalog.hub.revertDescription", { name: card.title, version: card.version })
          : t("catalog.hub.removeDescription", { name: card.title })}
        action={t("catalog.hub.revert")}
        close={dialog.close}
        run={async (signal) => {
          try {
            await profile.requestHub(server, ({ rpc, options }) => rpc.revert({ id: card.id, event: entry.id }, options), signal)
          } finally {
            if (entry.before) refreshHubProfile()
            else refreshLocalHubProfile("local")
          }
        }}
      />
    ))
  }

  const open = (item: CatalogItem) => {
    if ("publisher" in item) {
      const server = profile.server()
      if (item.kind === "scenario") {
        ctx.dialogs.open((dialog) => (
          <HubScenario
            item={item}
            server={() => profile.server() === server ? server : undefined}
            close={dialog.close}
            openPackage={(selection) => {
              dialog.close()
              props.openPackage(selection)
            }}
          />
        ))
        return
      }
      const updating = tab() === "updates" || (tab() === "catalog" && isUpdate(item))
      const online = updating || tab() === "catalog"
      const { id, tier, version } = item
      const installed = installationFor(item)

      const start = (installation: HubInstallation) => {
        profile.trySkill(server, { id: installation.skillID, name: installation.card.title }, "hub")
      }

      ctx.dialogs.open((dialog) => (
        <HubDetail
          item={item}
          installation={installed}
          updating={updating}
          history={() => {
            dialog.close()
            selectTab("history")
          }}
          remove={installed ? () => {
            dialog.close()
            removeHubSkill(installed)
          } : undefined}
          preview={online && item.kind === "skill" && installed?.status !== "blocked"
            ? (signal) => profile.requestHub(server, ({ rpc, options }) => rpc.preview({ id, tier, version, ...(updating && { update: true }) }, options), signal)
            : undefined}
          install={async (ticket, accepted, signal) => {
            try {
              return await profile.requestHub(server, ({ rpc, options }) => rpc.install({ ticket, accepted }, options), signal)
            } finally {
              refreshHubProfile()
            }
          }}
          start={(installation) => {
            dialog.close()
            start(installation)
          }}
          close={dialog.close}
        />
      ))

      return
    }

    if (!isReady(item)) return

    ctx.dialogs.open((dialog) => (
      <CatalogDetail
        tier={item.tier}
        kind={item.kind}
        copy={copy(item)}
        close={dialog.close}
        use={() => {
          dialog.close()

          if (stageD && item.id === checkAction.id) router.openPage("check-package", new URLSearchParams({ source: "catalog" }))
          else ctx.layout.draft({ prompt: t(`catalog.item.${item.id}.draft`) })
        }}
      />
    ))
  }

  return (
    <div class="min-h-0 flex-1 overflow-y-auto">
      <section class="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8">
        <header class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex flex-col gap-2">
            <h1 class="text-20-medium flex items-center gap-2 text-v2-text-text-base">
              <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-v2-background-bg-layer-03">
                <Icon name="archive" />
              </span>
              {t("catalog.title")}
            </h1>
            <p class="text-sm text-v2-text-text-muted">{t("catalog.description")}</p>
          </div>
          <ui.Button icon="plus" onClick={() => router.openPage("new-skill")}>
            {t("catalog.create")}
          </ui.Button>
        </header>

        <div
          role="group"
          aria-label={t("catalog.sections")}
          class="flex flex-wrap gap-2 border-b border-v2-border-border-muted pb-3"
        >
          <For each={tabs}>
            {(value) => (
              <button type="button" class={chip} aria-pressed={tab() === value} onClick={() => selectTab(value)}>
                {t(`catalog.tab.${value}`)}
              </button>
            )}
          </For>
        </div>

        <Show when={tab() === "history"}>
          <div class="flex flex-col gap-2">
            <Show when={history.loading}>
              <p role="status">{t("catalog.hub.historyReading")}</p>
            </Show>
            <For each={historySnapshot()?.events} fallback={
              <Show when={!history.loading}>
                <p role="status">{t(historySnapshot() ? "catalog.hub.noHistory" : "catalog.hub.historyUnavailable")}</p>
              </Show>
            }>
              {(entry) => (
                <article class="flex flex-wrap items-center gap-3 rounded-lg border border-v2-border-border-muted p-4">
                  <div class="min-w-0 grow basis-full break-words sm:basis-0">
                    <h2 class="text-16-medium">{(entry.after ?? entry.before)?.title}</h2>
                    <p class="text-xs text-v2-text-text-muted">
                      <time dateTime={entry.date}>{new Date(entry.date).toLocaleString()}</time>
                      {" · "}
                      {entry.before && entry.after
                        ? `${entry.before.version} → ${entry.after.version}`
                        : (entry.after ?? entry.before)?.version}
                    </p>
                  </div>
                  <span class="text-sm">{t(`catalog.hub.history.${entry.kind}`)}</span>
                  <Show when={entry.canRevert}>
                    <ui.Button disabled={history.loading} onClick={() => revert(entry)}>
                      {t("catalog.hub.revertLink")}
                    </ui.Button>
                  </Show>
                </article>
              )}
            </For>
          </div>
        </Show>
        <div class="flex-col gap-3" classList={{ flex: tab() !== "history", hidden: tab() === "history" }}>
          <input
            type="search"
            class="w-full rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3 py-2 text-sm"
            aria-label={t("catalog.search")}
            placeholder={t("catalog.searchPlaceholder")}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
          <div role="group" aria-label={t("catalog.who")} class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-semibold">{t("catalog.who")}</span>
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
            <span class="text-sm font-semibold">{t("catalog.type")}</span>
            <button type="button" class={chip} aria-pressed={!kind()} onClick={() => setKind(undefined)}>
              {t("catalog.all")}
            </button>
            <For each={kinds}>
              {(value) => (
                <button type="button" class={chip} aria-pressed={kind() === value} onClick={() => setKind(value)}>
                  {t(`catalog.types.${value}`)}
                </button>
              )}
            </For>
          </div>
          <p class="text-xs leading-5 text-v2-text-text-muted">{t("catalog.legend")}</p>
          <Show when={kind()}>
            {(value) => <p class="text-sm text-v2-text-text-muted">{t(`catalog.explain.${value()}`)}</p>}
          </Show>
        </div>

        <Show when={tab() === "catalog" && profile.offline()}>
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-v2-border-border-muted px-3 py-2 text-sm">
            <div class="min-w-0">
              <Show when={profile.offline()?.expires} fallback={
                <Show when={profile.hub()?.status === "disabled"}><p>{t("catalog.import.closed")}</p></Show>
              }>
                {(expires) => (
                  <>
                    <p>{t("catalog.import.source", {
                      expires: bundleDate(expires(), ctx.locale.locale()),
                    })}</p>
                    <Show when={expiresSoon(expires())}><p role="status">{t("catalog.import.renew")}</p></Show>
                  </>
                )}
              </Show>
            </div>
            <ui.Button onClick={openImport} disabled={!profile.server()}>{t("catalog.import.title")}</ui.Button>
          </div>
        </Show>

        <Show when={(tab() === "catalog" || tab() === "updates") && hubStatus()}>
          {(status) => (
            <div class="flex flex-wrap items-center gap-2 text-sm text-v2-text-text-muted" aria-live="polite">
              <p role={status() === "invalid" ? "alert" : undefined}>{t(`catalog.hub.status.${status()}`)}</p>
              <Show when={status() === "disabled" || status() === "invalid" || status() === "unavailable"}>
                <ui.Button onClick={() => profile.refreshHub()}>{t("catalog.hub.retry")}</ui.Button>
              </Show>
            </div>
          )}
        </Show>

        <Show when={tab() === "installed" && profile.installed()?.damaged}>
          <p role="alert">{t("catalog.hub.damaged")}</p>
        </Show>

        <Show
          when={items().length + own().length > 0 || (tab() === "updates" && hubStatus())}
          fallback={
            <div
              class="flex-col items-center gap-3 rounded-lg border border-v2-border-border-muted p-6 text-center"
              classList={{ flex: tab() !== "history", hidden: tab() === "history" }}
            >
              <p role="status">
                {t(
                  tab() === "mine" && profile.loading()
                    ? "catalog.own.reading"
                    : tab() === "mine" && !profile.inventory()
                      ? "catalog.own.unavailable"
                      : tier() || kind() || query().trim()
                        ? "catalog.noResults"
                        : tab() === "updates" ? "catalog.hub.noUpdates" : "catalog.empty",
                )}
              </p>
              <Show when={tier() || kind() || query().trim()}>
                <ui.Button onClick={reset}>{t("catalog.reset")}</ui.Button>
              </Show>
            </div>
          }
        >
          <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <For each={items()}>
              {(item) => {
                const hub = "publisher" in item ? item : undefined
                const ready = "publisher" in item || isReady(item)
                const installed = () => hub && installationFor(hub)
                const title = () => "publisher" in item ? item.title : copy(item).title
                const description = () => "publisher" in item ? item.summary : copy(item).description

                return (
                  <article class="flex min-w-0 flex-col gap-3 break-words rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-4">
                    <div class="flex items-center gap-2 text-xs text-v2-text-text-muted">
                      <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-v2-background-bg-layer-03">
                        <Icon name="file-document" />
                      </span>
                      {t(`catalog.kind.${item.kind}`)}
                      <button
                        type="button"
                        class="ms-auto grid size-8 place-items-center rounded-md text-xl hover:bg-v2-background-bg-layer-02 aria-pressed:bg-v2-background-bg-layer-02 aria-pressed:text-v2-text-text-base"
                        aria-label={t(isFavorite(item) ? "catalog.favorite.remove" : "catalog.favorite.add")}
                        aria-pressed={isFavorite(item)}
                        onClick={() => toggleFavorite(item)}
                      >
                        <span aria-hidden="true">{isFavorite(item) ? "★" : "☆"}</span>
                      </button>
                    </div>
                    <h2 class="text-16-medium text-v2-text-text-base">{title()}</h2>
                    <p class="flex-1 text-sm leading-5 text-v2-text-text-muted">{description()}</p>
                    <div class="flex flex-wrap items-center gap-2 text-sm">
                      <span class="rounded-md bg-v2-background-bg-layer-02 px-2 py-1 font-medium">
                        {t(`catalog.tier.${item.tier}`)}
                      </span>
                      <Show when={hub}>{(card) => <span class="text-v2-text-text-muted">{card().publisher}</span>}</Show>
                    </div>
                    <p class="text-xs leading-4 text-v2-text-text-muted">
                      {hub?.review
                        ? t("catalog.hub.reviewDate", { date: hub.review.date, reviewer: hub.review.reviewer })
                        : t(hub ? "catalog.hub.evidenceNone" : "catalog.noEvidence")}
                    </p>
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <ui.Button disabled={!ready} onClick={() => open(item)}>
                        {t(hub && isUpdate(hub) ? "catalog.hub.update" : hub && ((hub.kind !== "skill" && hub.kind !== "scenario") ||
                          (tab() === "installed" && installed()?.status !== "ready"))
                          ? "catalog.hub.details"
                          : `catalog.use.${item.kind}`)}
                      </ui.Button>
                      <span class="text-xs text-v2-text-text-muted">
                        {hub?.version ?? t(ready ? "catalog.available" : "catalog.soon")}
                        <Show when={installed()}>{(entry) => ` · ${t(`catalog.hub.installed.${entry().status}`)}`}</Show>
                      </span>
                    </div>
                  </article>
                )
              }}
            </For>
            <For each={own()}>
              {(skill) => (
                <article class="flex min-w-0 flex-col gap-3 break-words rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-4">
                  <div class="flex items-center gap-2 text-xs text-v2-text-text-muted">
                    <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-v2-background-bg-layer-03">
                      <Icon name="file-document" />
                    </span>
                    {t(skillOriginLabels[skill.origin])}
                  </div>
                  <h2 class="text-16-medium text-v2-text-text-base">{skill.name}</h2>
                  <p class="flex-1 text-sm leading-5 text-v2-text-text-muted">{skill.description}</p>
                  <div class="flex flex-wrap gap-2 text-xs">
                    <span class="rounded-md bg-v2-background-bg-layer-02 px-2 py-1">{t("catalog.tier.own")}</span>
                    <span class="rounded-md bg-v2-background-bg-layer-02 px-2 py-1">
                      {t(skill.blocked ? "catalog.own.status.blocked" : `catalog.own.status.${skill.status}`)}
                    </span>
                    <Show when={skill.origin === "file"}>
                      <span class="rounded-md bg-v2-background-bg-layer-02 px-2 py-1">
                        {t("catalog.own.unverified")}
                      </span>
                    </Show>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <ui.Button
                      disabled={operation().type === "pending" || skill.blocked}
                      onClick={() => useSkill(skill, "try")}
                    >
                      {t("catalog.own.try")}
                    </ui.Button>
                    <ui.Button
                      disabled={operation().type === "pending" || (skill.blocked && skill.status !== "enabled")}
                      onClick={() => useSkill(skill, skill.status === "enabled" ? "disable" : "enable")}
                    >
                      {t(skill.status === "enabled" ? "catalog.own.disable" : "catalog.own.enable")}
                    </ui.Button>
                    <Show when={tab() === "mine"}>
                      <ui.Button
                        disabled={operation().type === "pending"}
                        onClick={() => router.openPage("edit-skill", new URLSearchParams({ edit: skill.id }))}
                      >
                        {t("catalog.own.edit")}
                      </ui.Button>
                      <Show when={profile.inventory()?.exportAvailable}>
                        <ui.Button disabled={operation().type === "pending"} onClick={() => void saveFile(skill)}>
                          {t("catalog.own.export")}
                        </ui.Button>
                      </Show>
                      <ui.Button disabled={operation().type === "pending"} onClick={() => remove(skill)}>
                        {t("catalog.own.remove")}
                      </ui.Button>
                    </Show>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <ui.Button disabled>{t("catalog.own.publish")}</ui.Button>
                    <span class="text-xs text-v2-text-text-muted">{t("catalog.own.soon")}</span>
                  </div>
                  <Show
                    when={(() => {
                      const state = operation()

                      if ((state.type === "failed" || state.type === "export-blocked") && state.id === skill.id)
                        return state
                    })()}
                  >
                    {(failure) => {
                      const error = failure()
                      if (error.type === "failed")
                        return (
                          <p role="alert" class="text-sm">
                            {t("catalog.own.actionFailed")}
                          </p>
                        )
                      return (
                        <div role="alert" class="text-sm">
                          <p>{t("catalog.own.exportBlocked")}</p>
                          <ul class="list-disc ps-5">
                            <For each={error.locations}>
                              {(item) => (
                                <li>
                                  {item.part === "reference"
                                    ? t("catalog.own.exportReference", { number: item.number })
                                    : t(`catalog.own.${item.part}`)}
                                </li>
                              )}
                            </For>
                          </ul>
                        </div>
                      )
                    }}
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
