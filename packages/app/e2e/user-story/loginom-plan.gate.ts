import { expect, test } from "@playwright/test"
import { gatePlan } from "../../../server/test/fixture/loginom-gate-scenarios"
import { gateScreenshot, withLoginomGate } from "../utils/loginom-gate"

// The real service with a recorded model: the plan, the refusal, the switch of agent and the steps are all its own.
test("«Сначала план» · план, построение и отметки", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("Missing Playwright app URL")
  await withLoginomGate({ page, baseURL, scenario: "plan", info }, async (gate) => {
    const plan = page.getByRole("button", { name: "Сначала план", exact: true })
    const build = page.getByRole("button", { name: "Построить по плану", exact: true })

    await expect(plan).toHaveAttribute("aria-disabled", "false")
    await plan.click()
    await expect(plan).toHaveAttribute("aria-pressed", "true")
    await gate.editor.fill(gatePlan.task)
    await gate.submitTurn()

    await expect(build).toBeEnabled()
    await expect(page.locator('[data-component="plan-answer"][data-card]')).toHaveCount(1)
    await expect(page.getByText("Считать ли магазин «Склад», у которого нет продаж?")).toBeVisible()
    await expect(page.locator('[data-kind="tool-error-card"]')).toHaveCount(0)
    expect((await gate.status()).calls).toEqual([])
    await gateScreenshot(page, info, "01-plan")

    await gate.editor.fill(gatePlan.draft)
    await build.dblclick()
    await expect(page.getByText(`${gatePlan.request} ${gatePlan.draft}`, { exact: true })).toBeVisible()
    await gate.waitForHostStep()
    const steps = page.getByRole("list", { name: "Строю по плану", exact: true })
    await expect(steps.getByRole("listitem")).toHaveText([/готово$/, /готово$/, /сейчас$/, /впереди$/])
    await expect(steps.getByRole("listitem")).toContainText(gatePlan.steps)
    await expect(plan).toHaveAttribute("aria-pressed", "false")
    await expect(plan).toHaveAttribute("aria-disabled", "true")
    await expect(page.getByText("Режим «Сначала план» выключен", { exact: true })).toBeVisible()
    await expect(build).toHaveCount(0)
    await gateScreenshot(page, info, "02-build")

    await gate.releaseHostStep()
    await expect(page.getByText(gatePlan.reply, { exact: true })).toBeVisible()
    expect((await gate.status()).calls).toEqual(["dock_prepare"])
    await expect(plan).toHaveAttribute("aria-pressed", "false")
    await expect(build).toHaveCount(0)
    await gateScreenshot(page, info, "03-done")

    // The list leaves the conversation with the turn; the panel keeps the plan and its marks.
    if (info.project.name === "390") return
    await page.getByRole("button", { name: "Файлы и шаги", exact: true }).click()
    const kept = page.getByRole("list", { name: "План", exact: true }).getByRole("listitem")
    await expect(kept).toContainText(gatePlan.steps)
    await expect(kept).toContainText(gatePlan.steps.map(() => "Выполнено"))
  })
})
