import { expect, sourceURL, story } from "../../stories/playwright/story"

const fixtures = {
  host: sourceURL(new URL("./plugin-host.fixture.tsx", import.meta.url)),
  card: sourceURL(new URL("../../gui-plugins/src/loginom-gui/package-changes.fixture.tsx", import.meta.url)),
}

story("undo addresses the exact publication displayed in the package card", async ({ mount, page }) => {
  await mount("ui-line-comment--editor")
  await page.evaluate(async (fixtures) => {
    const { mountPlugins } = await import(fixtures.host)
    const { savedPackageCardFixture } = await import(fixtures.card)
    const { plugin, sessions } = savedPackageCardFixture()
    mountPlugins({ definitions: [plugin], locale: "ru", apiOverrides: { sessions } }).release()
  }, fixtures)

  const card = page.getByRole("region", { name: "Изменения пакета" })
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp /user/Продажи — v2.lgp")
  await expect(card.getByRole("region", { name: "Проверено приложением" })).toHaveCount(0)
  await card.getByRole("button", { name: "Отменить сохранение" }).click()
  await expect(card.getByRole("status")).toHaveText("/user/Копии агента/Продажи — правка агента.lgp")
  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
})
