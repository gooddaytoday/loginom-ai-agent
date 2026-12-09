import { CheckReport, type CheckedBranch } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import { Button } from "@opencode/ui/button"
import { Schema } from "effect"
import { For, Show } from "solid-js"
import type { CheckedFinding } from "./package-schema/contract"
import type definition from "./index"
import type { Plugin } from "@opencode/plugin/gui"

export const readCheckReport = Schema.decodeUnknownOption(CheckReport)

type Translate = Parameters<Plugin.Setup<typeof definition>>[0]["t"]

export function PackageCheckResult(props: {
  report: CheckReport
  t: Translate
  show: (finding: CheckedFinding) => void
  improve: () => void
}) {
  const t = props.t
  const edits = () => props.report.findings.flatMap((finding) => finding.edit ? [finding.edit] : [])

  const canPlan = () => props.report.source === "file" || Boolean(props.report.sourceVerified && props.report.planID)

  return (
    <section class="flex min-w-0 flex-col gap-3" aria-label={t("docs.result")}>
      <div>
        <h2 class="text-16-medium text-text-strong">
          {t(props.report.findings.length ? "check.complete" : "check.noFindings")}
        </h2>
        <p class="mt-1 break-words text-text-weak">
          {t("check.checked", { name: props.report.name, count: props.report.nodeCount })}
          {" · "}
          {t(props.report.source === "loginom" ? "packages.fromLoginom" : "packages.fromComputer")}
        </p>
      </div>
      <For each={props.report.trials}>{(trial) => (
        <p class="break-words text-sm">{trial.status === "completed"
          ? t("check.trialResult", { node: trial.nodeLabel ?? trial.nodeGuid, path: trial.copyPath, count: trial.rowCount })
          : t("check.trialUnconfirmed", { node: trial.nodeLabel ?? trial.nodeGuid, reason: trial.reason })}</p>
      )}</For>
      <Show when={props.report.findings.length}>
        <p class="font-medium">{t("check.summary", { findings: props.report.findings.length, edits: canPlan() ? edits().length : 0 })}</p>
        <table class="block w-full text-left text-sm sm:table sm:table-fixed">
          <thead class="max-sm:sr-only">
            <tr class="border-b border-border-weak-base">
              <th scope="col" class="p-2">
                {t("check.observation")}
              </th>
              <th scope="col" class="p-2">
                {t("check.where")}
              </th>
              <th scope="col" class="p-2">
                {t("check.suggestion")}
              </th>
            </tr>
          </thead>
          <tbody class="block sm:table-row-group">
            <For each={props.report.findings}>
              {(finding) => (
                <tr class="block border-b border-border-weak-base align-top sm:table-row">
                  <th scope="row" class="block break-words p-2 sm:table-cell">
                    {finding.observation}
                  </th>
                  <td class="block break-words px-2 pb-2 sm:table-cell sm:pt-2">
                    <span class="font-medium sm:hidden">{t("check.where")} </span>
                    {finding.where}
                    <Show when={finding.nodeGuids.length > 0 && props.report.packageGuid}>
                      {(packageGuid) => (
                        <Button
                          class="mt-1 flex"
                          type="button"
                          size="small"
                          variant="ghost"
                          onClick={() =>
                            props.show({
                              text: finding.observation,
                              nodeGuids: finding.nodeGuids,
                              packageGuid: packageGuid(),
                              checked: true,
                            })
                          }
                        >
                          {t("showOnSchema")}
                        </Button>
                      )}
                    </Show>
                  </td>
                  <td class="block break-words px-2 pb-2 sm:table-cell sm:pt-2">
                    <p class="font-medium">{t(finding.edit && canPlan() ? "check.editStatus" : finding.question ? "check.questionStatus" : "check.adviceStatus")}</p>
                    {finding.suggestion}
                    <Show when={finding.question}>{(question) => <p class="mt-1">{question()}</p>}</Show>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <Show when={edits().length && canPlan()}>
          <div class="flex min-w-0 flex-col gap-2">
            <h3 class="font-medium">{t("check.planned")}</h3>
            <ul class="list-disc break-words pl-5">
              <For each={edits()}>{(edit) => {
                if (edit.mode === "branch") return <BranchEdit edit={edit} t={t} />

                if (edit.mode === "rename_only") {
                  return (
                    <li>
                      {t("check.rename", { before: edit.before, after: edit.label })}
                      <p class="text-text-weak">{t("check.confirmCaption")}</p>
                    </li>
                  )
                }

                return (
                  <li>
                    {edit.before} — {edit.description}
                    <details>
                      <summary>{t("check.parametersDetail")}</summary>
                      <pre class="whitespace-pre-wrap break-words text-xs">{JSON.stringify(edit.parameters, null, 2)}</pre>
                    </details>
                    <p class="text-text-weak">{t("check.confirmSettings")}</p>
                  </li>
                )
              }}</For>
            </ul>
            <Button type="button" class="self-start" variant="neutral" onClick={props.improve}>
              {t(props.report.source === "file" ? "check.discussEdits" : "check.improve")}
            </Button>
          </div>
        </Show>
      </Show>
    </section>
  )
}

function BranchEdit(props: {
  edit: CheckedBranch
  t: Translate
}) {
  const t = props.t

  return (
    <li>
      {t("check.branch", { title: props.edit.title })}
      <ol class="list-decimal space-y-1 pl-5 text-sm">
        <For each={props.edit.steps}>{(step) => (
          <li>
            <span class="font-medium">{step.label}</span>{" "}
            <span class="text-text-weak">({step.nodeType} / {step.operation})</span>
            <Show when={step.inputs.length}>
              <ul class="space-y-1 text-text-weak">
                <For each={step.inputs}>{(input) => (
                  <li>{t(input.port === "variables" ? "check.branchVariablesLink" : "check.branchDataLink", {
                    source: input.sourceLabel || input.ref,
                    output: input.output + 1,
                    input: input.input + 1,
                  })}</li>
                )}</For>
              </ul>
            </Show>
            <Show when={Object.keys(step.parameters).length}>
              <details>
                <summary>{t("check.parametersDetail")}</summary>
                <pre class="whitespace-pre-wrap break-words text-xs">{JSON.stringify(step.parameters, null, 2)}</pre>
              </details>
            </Show>
          </li>
        )}</For>
      </ol>
      <p class="mt-1 text-text-weak">{t("check.branchVerify", {
        node: props.edit.steps.find((step) => step.key === props.edit.verify.step)?.label ?? props.edit.verify.step,
        rows: props.edit.verify.rows,
        columns: props.edit.verify.columns.join(", "),
      })}</p>
    </li>
  )
}
