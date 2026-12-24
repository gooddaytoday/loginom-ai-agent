import { expect, test } from "bun:test"
import en from "./i18n/en"
import ru from "./i18n/ru"
import { failureText } from "./network/refusal"

type Input = Parameters<typeof failureText>[2]

const network = {
  mode: "closed",
  saved: "closed",
  allowed: ["http://model.example:8000"],
  managed: false,
  policyFile: "/etc/loginom-ai-agent/policy.json",
} as const

const say = (texts: Record<string, string>, issue: string, input: Input) =>
  failureText(
    { t: (key, values = {}) => Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{{${name}}}`, value), texts[key] ?? key) },
    issue,
    input,
  )

test.each<[string, string, Input, string]>([
  [
    "the administrator's list",
    "modelServerAddressNotAllowed",
    { address: "http://other.example/v1?key=secret", network: { ...network, managed: true }, allowed: network.allowed },
    "Закрытый контур не пускает к http://other.example. Разрешены: http://model.example:8000. Изменить список может администратор.",
  ],
  [
    "an administrator who allows nothing",
    "addressNotAllowed",
    { address: "https://loginom.example/app/", network: { ...network, managed: true }, allowed: [] },
    "Закрытый контур не пускает к https://loginom.example. Разрешены: только этот компьютер. Изменить список может администратор.",
  ],
  [
    "the stand, which the administrator did not list",
    "publicStandClosed",
    { address: "https://app.loginom.ai/app/", network: { ...network, managed: true } },
    "Закрытый контур не пускает к https://app.loginom.ai. Разрешены: http://model.example:8000. Изменить список может администратор.",
  ],
  [
    "the employee's own contour",
    "networkClosed",
    { address: "https://loginom.example/app/", network },
    "Закрытый контур не пускает к https://loginom.example. Подключите его в настройках «Loginom» или «Свой сервер».",
  ],
  [
    "a server that does not answer",
    "modelServerUnreachable",
    { address: "http://model.example:8000/v1", network },
    "Адрес разрешён, но сервер не отвечает. Закрытый контур ни при чём.",
  ],
  [
    "Loginom that does not answer",
    "loginUnavailable",
    { address: "https://loginom.example/app/", network: { ...network, managed: true } },
    "Адрес разрешён, но сервер не отвечает. Закрытый контур ни при чём.",
  ],
  [
    "a broken file of the administrator",
    "addressNotAllowed",
    {
      address: "https://loginom.example/app/",
      network: { ...network, allowed: [], managed: true, issue: { file: "/etc/loginom-ai-agent/policy.json", reason: "syntax" } },
    },
    "Настройка администратора повреждена, сеть закрыта. В файле политики ошибка синтаксиса JSON. Файл: /etc/loginom-ai-agent/policy.json",
  ],
  [
    "a broken file of the employee",
    "modelServerAddressNotAllowed",
    { address: "http://model.example/v1", network: { ...network, allowed: [], issue: { file: "/profile/network.json", reason: "settings" } } },
    "Файл настроек сети повреждён, поэтому сеть закрыта. Файл: /profile/network.json",
  ],
])("a refusal by %s names what to do", (_name, issue, input, text) => {
  expect(say(ru, issue, input)).toBe(text)
  expect(say(en, issue, input)).not.toMatch(/\{\{|[а-яё]/i)
})

test("outside the contour, and for other faults, the form keeps its own words", () => {
  expect(say(ru, "modelServerUnreachable", { address: "http://model.example/v1" })).toBe(ru.modelServerUnreachable)
  expect(say(ru, "loginUnavailable", { address: "x", network: { ...network, mode: "online", saved: "online" } })).toBe(
    ru.loginUnavailable,
  )
  expect(say(ru, "publicStandClosed", { address: "https://app.loginom.ai", network })).toBe(ru.publicStandClosed)
  expect(say(ru, "modelServerNoModels", { address: "http://model.example/v1", network })).toBe(ru.modelServerNoModels)
})
