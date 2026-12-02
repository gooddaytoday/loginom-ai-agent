import type { HubCard } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { usePlugin } from "@opencode/plugin/gui"
import { Show } from "solid-js"
import type definition from "./index"

export function HubDetail(props: { item: HubCard; close: () => void }) {
  const { t, ui } = usePlugin<typeof definition>()

  return (
    <ui.Dialog
      title={props.item.title}
      description={props.item.summary}
      footer={<ui.Button onClick={props.close}>{t("catalog.close")}</ui.Button>}
    >
      <div class="flex flex-col gap-4 break-words text-sm leading-5">
        <p class="whitespace-pre-line">{props.item.description}</p>
        <section>
          <h3 class="font-semibold">{t("catalog.who")}</h3>
          <p>
            {t(`catalog.tier.${props.item.tier}`)} · {props.item.publisher}
          </p>
          <p>{t(`catalog.trust.${props.item.tier}`)}</p>
        </section>
        <section>
          <h3 class="font-semibold">{t("catalog.hub.evidence")}</h3>
          <Show when={props.item.review} fallback={<p>{t("catalog.hub.evidenceNone")}</p>}>
            {(review) => (
              <>
                <p>{t("catalog.hub.reviewDate", { date: review().date, reviewer: review().reviewer })}</p>
                <ul class="list-disc ps-5">
                  <li>{t("catalog.hub.reviewPermissions")}</li>
                  <li>{t("catalog.hub.reviewText")}</li>
                  <li>{t("catalog.hub.reviewFiles")}</li>
                  <li>{t("catalog.hub.reviewExample")}</li>
                </ul>
              </>
            )}
          </Show>
        </section>
        <section>
          <h3 class="font-semibold">{t("catalog.permissions")}</h3>
          <p>{t(props.item.needs.loginom ? "catalog.hub.loginomNeeded" : "catalog.hub.loginomNotNeeded")}</p>
          <p>{t("catalog.hub.noGrant")}</p>
        </section>
        <dl class="grid grid-cols-2 gap-3">
          <div>
            <dt class="font-semibold">{t("catalog.hub.version")}</dt>
            <dd>{props.item.version}</dd>
          </div>
          <div>
            <dt class="font-semibold">{t("catalog.hub.size")}</dt>
            <dd>{t("catalog.hub.bytes", { size: props.item.size })}</dd>
          </div>
          <div>
            <dt class="font-semibold">{t("catalog.compatibility")}</dt>
            <dd>Loginom AI Agent {props.item.requires.agent}</dd>
            <Show when={props.item.requires.loginom}>{(range) => <dd>Loginom {range()}</dd>}</Show>
          </div>
          <div>
            <dt class="font-semibold">{t("catalog.hub.network")}</dt>
            <dd>{t(props.item.needs.internet ? "catalog.hub.internetNeeded" : "catalog.hub.offline")}</dd>
          </div>
        </dl>
      </div>
    </ui.Dialog>
  )
}
