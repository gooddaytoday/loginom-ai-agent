const text = document.querySelector("#wait")

// Пока страница открыта, человек держит очередь: портал забывает тех, кто перестал спрашивать.
async function ask() {
  const response = await fetch("/account/open", { method: "POST" }).catch(() => undefined)
  if (response?.status === 401) return location.replace("/account/login")
  const answer = response?.ok ? await response.json() : undefined
  if (answer?.state === "ready") return location.replace("/studio/")
  text.textContent = words(answer)
  setTimeout(ask, answer?.state === "starting" ? 1000 : 5000)
}

function words(answer) {
  if (!answer) return "Сервис не отвечает. Пробуем снова, ничего нажимать не нужно."
  if (answer.state === "starting") return "Обычно это занимает несколько секунд."
  const queue = answer.before ? `Перед вами: ${answer.before}.` : "Вы следующий."
  if (answer.state === "waiting") return `Сейчас все места заняты. ${queue} Оставьте страницу открытой, она откроется сама.`
  return `Свободных мест пока нет. ${queue} Можно закрыть страницу и зайти позже.`
}

ask()
