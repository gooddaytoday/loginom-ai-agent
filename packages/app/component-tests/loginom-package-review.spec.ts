import { join } from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, sourceURL, story } from "../../stories/playwright/story"

const fixtures = {
  host: sourceURL(new URL("./plugin-host.fixture.tsx", import.meta.url)),
  card: sourceURL(new URL("../../gui-plugins/src/loginom-gui/package-review.fixture.tsx", import.meta.url)),
}

async function mountReviewCard(page: Page) {
  await page.evaluate(async (fixtures) => {
    const { mountPlugins } = await import(fixtures.host)
    const { packageReviewCardFixture } = await import(fixtures.card)
    const { plugin, sessions } = packageReviewCardFixture()
    mountPlugins({ definitions: [plugin], locale: "ru", apiOverrides: { sessions } }).release()
  }, fixtures)
}

async function assertNoCardOverflow(card: Locator) {
  const metrics = await card.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return {
      internalOverflow: el.scrollWidth - el.clientWidth,
      rightOverflow: rect.right - window.innerWidth,
    }
  })
  expect(metrics.internalOverflow).toBeLessThanOrEqual(1)
  expect(metrics.rightOverflow).toBeLessThanOrEqual(1)
}

for (const width of [1280, 390] as const) {
  story(`package review card questions and fix at ${width}px`, async ({ mount, page }) => {
    await page.setViewportSize({ width, height: 960 })
    await mount("ui-line-comment--editor")
    await mountReviewCard(page)

    const card = page.getByRole("region", { name: /Итог проверки/ })
    await expect(card).toBeVisible()
    await assertNoCardOverflow(card)

    const shotDir = process.env.LOGINOM_REVIEW_SHOT_DIR
    const shot = async (name: string) => {
      if (shotDir) await card.screenshot({ path: join(shotDir, `review-${name}-${width}.png`) })
    }
    await shot("initial")

    // Every finding is on the first screen, and the lists add up to the number on top.
    await expect(card.getByText("Нашёл 7 замечаний")).toBeVisible()
    await expect(card.getByText("Исправлю 5, 2 на заметку.")).toBeVisible()
    await expect(card.locator('[data-review-list="fix"] li')).toHaveCount(5)
    await expect(card.locator('[data-review-list="note"] li')).toHaveCount(2)
    await expect(card.locator('[data-finding-id="shared-folder"]')).toContainText(
      "Сам не исправлю. Попросите администратора закрыть папку",
    )
    await expect(card.locator('[data-finding-id="shared-folder"]').getByRole("button", { name: "Исправить тоже" })).toHaveCount(0)

    // One question at a time, with the agent's advice marked; what happens without an answer is said beside the button.
    await expect(card.getByText("Вопрос 1 из 1")).toBeVisible()
    await expect(card.getByRole("button", { name: "Да, весь день советую" })).toBeVisible()
    await expect(card.getByText("Без ответа: 1, сделаю, как советую.")).toBeVisible()
    await card.getByRole("button", { name: "Оставить как есть" }).click()
    await expect(card.getByText("Вопрос 1 из 1")).toBeHidden()
    await expect(card.getByText(/Без ответа/)).toBeHidden()
    await expect(card.getByRole("button", { name: "Исправить 4" })).toBeEnabled()
    // The button that has just answered is gone, and the same key pressed again sends nothing.
    await expect(card.getByRole("button", { name: "Исправить 4" })).not.toBeFocused()
    const left = card.locator('[data-review-list="leave"] li')
    await expect(left).toHaveCount(1)
    await expect(left).toContainText("ваш ответ")
    await left.getByRole("button", { name: "Изменить" }).click()
    await card.getByRole("button", { name: "Да, весь день советую" }).click()
    await expect(card.locator('[data-finding-id="period"]')).toContainText("Да, весь день · ваш ответ")

    // A note joins the fix, a fix can leave it, and a word of one's own keeps the text field while it is typed.
    await card.locator('[data-finding-id="discounts"]').getByRole("button", { name: "Исправить тоже" }).click()
    await expect(card.getByRole("button", { name: "Исправить 6" })).toBeEnabled()
    await card.locator('[data-finding-id="generic-node-name"]').getByRole("button", { name: "Убрать" }).click()
    await expect(card.getByRole("button", { name: "Исправить 5" })).toBeEnabled()
    const filter = card.locator('[data-finding-id="duplicate-date-filter"]')
    await filter.getByRole("button", { name: "Повторяется фильтр по дате продажи" }).click()
    await filter.getByRole("button", { name: "Вынести даты в переменные сценария" }).click()
    const own = filter.getByRole("textbox")
    await own.pressSequentially("как в прошлом отчёте")
    await expect(own).toHaveValue("как в прошлом отчёте")
    await expect(own).toBeFocused()
    await assertNoCardOverflow(card)
    await shot("open")

    await card.getByRole("button", { name: "Исправить 5" }).click()
    await expect(card.getByText("Исправляю 5 в копии. Ваш пакет не изменится.")).toBeVisible()
    await expect(card.locator('[data-finding-id="shared-folder"]')).toBeVisible()
    await expect(card.locator('[data-finding-id="generic-node-name"]')).toContainText("вы убрали")
    await expect(card.getByRole("button", { name: /Исправить|Убрать|Изменить/ })).toHaveCount(0)
    await assertNoCardOverflow(card)
    await shot("submitted")
  })
}
