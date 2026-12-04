import { expect, type Locator } from "@playwright/test"

export const narrowViewports = [
  { width: 360, height: 740 },
  { width: 390, height: 844 },
]

export async function expectTextToFit(text: Locator) {
  await expect(text).toBeVisible()
  await expect
    .poll(() =>
      text.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(element)
        const rects = Array.from(range.getClientRects())

        if (!rects.length) return Infinity

        return Math.max(
          ...rects.map((rect) =>
            Math.max(
              bounds.left - rect.left,
              rect.right - bounds.right,
              bounds.top - rect.top,
              rect.bottom - bounds.bottom,
            ),
          ),
        )
      }),
    )
    .toBeLessThanOrEqual(1)
}

export async function expectTargetSize(target: Locator, minHeight = 24) {
  await expect(target).toBeVisible()
  const bounds = await target.boundingBox()

  if (!bounds) throw new Error("Missing control bounds")

  expect(bounds.width).toBeGreaterThanOrEqual(24)
  expect(bounds.height).toBeGreaterThanOrEqual(minHeight)
}
