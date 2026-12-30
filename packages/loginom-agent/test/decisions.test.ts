import { describe, expect, test } from "bun:test"
import { changedTotals, decisionLines, readDecisions, sameValue, validateDecisions, type DecisionsReport } from "../src/decisions-contract"

const report = (change: Partial<DecisionsReport> = {}): DecisionsReport => ({
  version: 1,
  request: [{ text: "Потери по участкам за третий квартал", status: "done" }],
  decisions: [{ text: "Акты без решения комиссии браком не считал: 212 актов", effect: "result" }],
  data: [],
  totals: [],
  ...change,
})
const facts = [
  { id: "acts:Комиссия, количество:empty", text: "Пусто в 212 строках из 1848" },
  { id: "acts:Номер акта:repeated", text: "41 номер встречается не один раз" },
]

describe("what a report has to say", () => {
  test("a full report passes", () => {
    expect(
      validateDecisions(
        report({
          data: [
            { fact: facts[0]!.id, text: "Акты без решения комиссии браком не считал", effect: "result" },
            { fact: facts[1]!.id, text: "Переписанные акты посчитал оба раза", effect: "result" },
          ],
          question: "Считать акты без решения комиссии браком?",
        }),
        facts,
      ),
    ).toBeUndefined()
  })

  test("every fact the application found needs a word, and the refusal repeats it", () => {
    const refusal = validateDecisions(report({ data: [{ fact: facts[0]!.id, text: "Не считал", effect: "result" }] }), facts)
    expect(refusal).toContain(facts[1]!.id)
    expect(refusal).toContain(facts[1]!.text)
    expect(refusal).not.toContain(facts[0]!.id)
  })

  test("an oddity that moves the result by the agent's own choice needs a question", () => {
    const data = [
      { fact: facts[0]!.id, text: "Акты без решения комиссии браком не считал", effect: "result" as const },
      { fact: facts[1]!.id, text: "Действует последний по дате акт", effect: "told" as const },
    ]
    expect(validateDecisions(report({ data }), facts)).toContain("question is missing")
    expect(validateDecisions(report({ data, question: "Считать такие акты браком?" }), facts)).toBeUndefined()
    // What the user has settled, or what moves nothing, is no reason to ask.
    const settled = data.map((item) => ({ ...item, effect: "told" as const }))
    expect(validateDecisions(report({ data: settled }), facts)).toBeUndefined()
    expect(validateDecisions(report({ data: [settled[0]!, { ...data[1]!, effect: "none" }] }), facts)).toBeUndefined()
  })

  test("a fact that the application did not name is refused", () => {
    expect(validateDecisions(report({ data: [{ fact: "acts:Цех:empty", text: "Пусто", effect: "none" }] }), facts.slice(0, 0))).toContain(
      "acts:Цех:empty",
    )
  })

  test("a report without the conditions of the request is refused", () => {
    expect(validateDecisions(report({ request: [] }), [])).toContain("request")
  })

  test("one question at most, and it is a question", () => {
    expect(validateDecisions(report({ question: "Считать браком? А повторы?" }), [])).toContain("question")
    expect(validateDecisions(report({ question: "Считать браком" }), [])).toContain("question")
  })

  test("a line longer than a person reads is refused by its place", () => {
    expect(validateDecisions(report({ decisions: [{ text: "а".repeat(201), effect: "detail" }] }), [])).toContain("decisions 1")
  })

  test("a later report names the same totals, and a change needs its conclusion", () => {
    const earlier = [
      { name: "Потери, руб.", value: "4 351 855,15" },
      { name: "Участков выше нормы", value: "0" },
    ]
    const totals = [
      { name: "Потери, руб.", value: "4 683 099,30" },
      { name: "Участков выше нормы", value: "2" },
    ]
    expect(validateDecisions(report({ totals: totals.slice(0, 1) }), [], earlier)).toContain("Участков выше нормы")
    expect(validateDecisions(report({ totals }), [], earlier)).toContain("conclusion")
    expect(validateDecisions(report({ totals, conclusion: "Сварка и цинкование теперь выше нормы" }), [], earlier)).toBeUndefined()
    expect(validateDecisions(report({ totals: earlier }), [], earlier)).toBeUndefined()
  })

  test("a total that is no longer counted is given up once, and the earlier ones leave room for five new", () => {
    const earlier = [
      { name: "Потери, руб.", value: "нет" },
      { name: "Выпущено, шт.", value: "908 530" },
    ]
    const fresh = ["а", "б", "в", "г", "д"].map((name) => ({ name, value: "1" }))
    expect(validateDecisions(report({ totals: [...fresh, earlier[1]!] }), [], earlier)).toBeUndefined()
  })

  test("at most five totals, each named once", () => {
    const totals = ["а", "б", "в", "г", "д", "е"].map((name) => ({ name, value: "1" }))
    expect(validateDecisions(report({ totals }), [])).toContain("totals")
    expect(validateDecisions(report({ totals: [totals[0]!, totals[0]!] }), [])).toContain("totals")
  })
})

describe("what changed since the earlier report", () => {
  test("the application compares the totals itself, spaces aside", () => {
    expect(
      changedTotals(
        [
          { name: "Потери, руб.", value: "4 351 855,15" },
          { name: "Выпущено, шт.", value: "908\u00a0530" },
        ],
        [
          { name: "Выпущено, шт.", value: "908 530" },
          { name: "Потери, руб.", value: "4 683 099,30" },
          { name: "Брак, %", value: "2,01" },
        ],
      ),
    ).toEqual([{ name: "Потери, руб.", before: "4 351 855,15", after: "4 683 099,30" }])
  })

  test("the same number written another way asks for no conclusion", () => {
    const earlier = [{ name: "Долг", value: "8 275 000 ₽" }]
    const now = (value: string) => report({ totals: [{ name: "Долг", value }] })
    expect(changedTotals(earlier, now("8275000,00 ₽").totals)).toEqual([])
    expect(validateDecisions(now("8275000,00 ₽"), [], earlier)).toBeUndefined()
    expect(validateDecisions(now("8275000,01 ₽"), [], earlier)).toContain("conclusion is missing")
  })

  test.each([
    ["8 275 000", "8275000,00"],
    ["8\u00a0275\u202f000", "8 275 000"],
    ["12,4 %", "12.40%"],
    ["-15,5", "\u221215.5"],
    ["0,125", "0.1250"],
    ["0,000", "0"],
    // A group of digits before it, or four in a row, leave only one way to read the comma.
    ["1 234,500 кг", "1234,5 кг"],
    ["8 275,0 тыс. руб.", "8 275 тыс.\u00a0руб."],
    ["123456789012345678901,10", "123 456 789 012 345 678 901,1"],
    // Not a number, but the same text: spaces aside, as before.
    ["от 5 до 7", "от 5 до\u00a07"],
    ["12 / 15", "12/15"],
    ["1,234", "1,234"],
  ])("%s and %s are the same", (one, other) => {
    expect([sameValue(one, other), sameValue(other, one)]).toEqual([true, true])
  })

  test.each([
    ["12,4 %", "12,39 %"],
    ["123456789012345678901", "123456789012345678902"],
    ["15", "-15"],
    ["100 ₽", "100 %"],
    ["100 ₽", "100"],
    ["100 тыс. руб.", "100 руб."],
    // A thousand or a fraction: a number called changed for nothing is better than a change nobody is told of.
    ["1,234", "1234"],
    ["1,230", "1,23"],
    ["100.000 ₽", "100 ₽"],
    ["1.234.567", "1234567"],
    ["1,234.50", "1234,5"],
    ["12/15", "12"],
    ["12/15", "12,0/15"],
    ["01.10.2026", "1.1.2026"],
    ["12.10.2026", "12.1.2026"],
    ["от 5 до 7", "от 5,0 до 7"],
    ["3 ч 20 мин", "3,0 ч 20 мин"],
    ["007", "7"],
    ["12 34,0", "12 34"],
  ])("%s and %s are not", (one, other) => {
    expect([sameValue(one, other), sameValue(other, one)]).toEqual([false, false])
  })
})

describe("the three lines under the answer", () => {
  test("a condition that was not met comes first, then what moves the result", () => {
    const lines = decisionLines(
      report({
        request: [
          { text: "Потери по участкам", status: "done" },
          { text: "Доля по сменам не сделана: смены нет в файле", status: "not_done" },
        ],
        decisions: [
          { text: "Проценты округлил до двух знаков", effect: "detail" },
          { text: "Акты без решения комиссии браком не считал", effect: "result" },
        ],
        data: [
          { fact: "a", text: "Пустые смены на расчёт не влияют", effect: "none" },
          { fact: "b", text: "Переписанные акты посчитал оба раза", effect: "result" },
          { fact: "c", text: "Строки без артикула не вошли", effect: "result" },
        ],
      }),
    )
    expect(lines.shown).toEqual([
      "Доля по сменам не сделана: смены нет в файле",
      "Акты без решения комиссии браком не считал",
      "Переписанные акты посчитал оба раза",
    ])
    expect(lines.rest).toEqual([
      "Строки без артикула не вошли",
      "Проценты округлил до двух знаков",
      "Пустые смены на расчёт не влияют",
    ])
  })

  test("details alone stay behind the button, met conditions are not listed", () => {
    expect(decisionLines(report({ decisions: [{ text: "Округлил", effect: "detail" }] }))).toEqual({ shown: [], rest: ["Округлил"] })
  })

  test("what the user settled takes no line at all", () => {
    expect(
      decisionLines(
        report({
          decisions: [
            { text: "Списания отнёс к кварталу выпуска партии", effect: "told" },
            { text: "Акты без решения комиссии браком не считал", effect: "result" },
          ],
          data: [{ fact: "a", text: "Действует последний по дате акт", effect: "told" }],
        }),
      ),
    ).toEqual({ shown: ["Акты без решения комиссии браком не считал"], rest: [] })
  })

  test("the same line twice is shown once", () => {
    const text = "Акты без решения комиссии браком не считал"
    expect(decisionLines(report({ decisions: [{ text, effect: "result" }], data: [{ fact: "a", text, effect: "result" }] })).shown).toEqual([text])
  })
})

test("a record of another version is not read, one with a field of a later version is", () => {
  expect(readDecisions({ ...report(), version: 2 })).toBeUndefined()
  expect(readDecisions({ ...report(), later: true })?.decisions).toHaveLength(1)
  expect(readDecisions(undefined)).toBeUndefined()
  const changes = [{ name: "Потери, руб.", before: "1", after: "2" }]
  expect(readDecisions({ ...report(), changes })?.changes).toEqual(changes)
})
