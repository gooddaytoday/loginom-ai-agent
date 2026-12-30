import type { OpenCodeClient } from "@opencode/client/promise"
import { PermissionDock } from "@opencode/plugin/gui/builtin"
import { useLanguage } from "@/runtime/i18n/language"
import { usePluginHost } from "@/runtime/plugin/host"
import { useManagedNavigationConnection } from "@/runtime/plugin/navigation"
import { Contribution } from "@/runtime/plugin/render"
import { createMemo, Show, type JSX } from "solid-js"
import { SessionElicitationDock } from "@/session/requests/session-elicitation-dock"
import { permissionToolDescription, SessionPermissionDock } from "@/session/requests/session-permission-dock"
import { SessionQuestionDock } from "@/session/requests/session-question-dock"
import { questionMotion } from "@/session/requests/question-motion"
import { useSettings } from "@/settings/model"
import { SessionWebSearchDock } from "@/session/requests/session-websearch-dock"
import type { SessionComposerRegionController } from "./session-composer-region-controller"
import { ComposerMorph, Grow } from "./spring-height"

type SessionComposerRegionState = Pick<
  SessionComposerRegionController["state"],
  | "questionRequest"
  | "elicitationRequest"
  | "websearch"
  | "permissionRequest"
  | "permissionResponding"
  | "decide"
  | "blocked"
>

export type SessionComposerRegionViewController = Pick<
  SessionComposerRegionController,
  "centered" | "onResponseSubmit" | "setDockRef" | "child" | "showComposer"
> & { state: SessionComposerRegionState }

export function SessionComposerRegion(props: {
  controller: SessionComposerRegionViewController
  above?: JSX.Element
  composer: JSX.Element
  subagent: JSX.Element
  permission?: {
    client: OpenCodeClient
    directory: string
    confirm: (requestID: string) => void
  }
}) {
  const controller = props.controller
  const settings = useSettings()
  const host = props.permission && usePluginHost()
  const product = props.permission && useManagedNavigationConnection()
  const language = useLanguage()

  const face = createMemo(() => {
    const websearch = controller.state.websearch.request()
    const question = controller.state.questionRequest()
    const elicitation = controller.state.elicitationRequest()
    const permission = controller.state.permissionRequest()
    const composer = controller.showComposer() && !controller.child() && !controller.state.blocked()

    return { key: composer ? "composer" : "docks", websearch, question, elicitation, permission, composer }
  })

  return (
    <div
      ref={controller.setDockRef}
      data-component="session-composer-dock"
      class="w-full shrink-0 flex flex-col justify-center items-center pb-3 pointer-events-none"
    >
      {/* Only the docks and composer take the pointer; the gaps beside them belong to the timeline underneath. */}
      <div
        classList={{
          "w-full px-3 *:pointer-events-auto": true,
          "md:max-w-session md:mx-auto": controller.centered(),
        }}
      >
        <div class="relative z-[70] flex flex-col">
          {props.above}
          <ComposerMorph
            face={face()}
            instant={(face) => !!face.question && (!settings.general.newQuestionUI() || !questionMotion())}
          >
            {(current) => (
              <div class="flex flex-col">
                <Grow when={current().websearch} fade card class={controller.child() ? "mb-2" : undefined}>
                  <SessionWebSearchDock model={controller.state.websearch} onSubmit={controller.onResponseSubmit} />
                </Grow>
                <Grow
                  when={current().question}
                  instant={!settings.general.newQuestionUI() || !questionMotion()}
                  fade
                  card
                  class={controller.child() ? "mb-2" : undefined}
                >
                  {(request) => (
                    <SessionQuestionDock
                      request={request}
                      onSubmit={controller.onResponseSubmit}
                      keepOnEscape={!!product?.()}
                    />
                  )}
                </Grow>

                <Grow when={current().elicitation} fade card class={controller.child() ? "mb-2" : undefined}>
                  {(request) => <SessionElicitationDock request={request} onSubmit={controller.onResponseSubmit} />}
                </Grow>

                <Grow when={current().permission} fade card class={controller.child() ? "mb-2" : undefined}>
                  {(request) => {
                    const item = createMemo(
                      () => {
                        const permission = props.permission
                        const entry = host?.items(PermissionDock).find((entry) => entry.value.matches(request))

                        return permission && entry && { permission, entry }
                      },
                      undefined,
                      {
                        // A Location refresh can supply the same dock inputs during an interaction.
                        equals: (previous, next) => previous === next || (
                          !!previous && !!next && previous.entry === next.entry &&
                          previous.permission.client === next.permission.client &&
                          previous.permission.directory === next.permission.directory &&
                          previous.permission.confirm === next.permission.confirm
                        ),
                      },
                    )

                    const fallback = () => (
                      <SessionPermissionDock
                        request={request}
                        responding={controller.state.permissionResponding()}
                        onDecide={(response) => {
                          controller.onResponseSubmit()
                          controller.state.decide(response)
                        }}
                      />
                    )

                    return (
                      <Show when={item()} keyed fallback={fallback()}>
                        {({ entry, permission }) => (
                          <Contribution plugin={entry.plugin} fallback={fallback}>
                            {() =>
                              entry.value.render({
                                request,
                                client: permission.client,
                                directory: permission.directory,
                                description: permissionToolDescription(request.action, language.t),
                                confirm: () => {
                                  permission.confirm(request.id)
                                  controller.onResponseSubmit()
                                },
                              })
                            }
                          </Contribution>
                        )}
                      </Show>
                    )
                  }}
                </Grow>

                <Show when={current().composer}>
                  <div
                    classList={{
                      "relative z-[70]": true,
                    }}
                  >
                    {props.composer}
                  </div>
                </Show>
              </div>
            )}
          </ComposerMorph>
          <Show when={controller.showComposer() && controller.child()}>{props.subagent}</Show>
        </div>
      </div>
    </div>
  )
}
