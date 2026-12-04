import { generateKeyPairSync, sign } from "node:crypto"
import { buildCatalog } from "@loginom-ai-agent/loginom-hub-schema/build"
import { Metadata, MetadataKind, Signature } from "@tufjs/models"

function signer() {
  const keys = generateKeyPairSync("ed25519")
  return {
    publicKey: keys.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex"),
    sign: (bytes: Uint8Array) => sign(null, bytes, keys.privateKey),
  }
}

const presets = {
  requires: { agent: ">=0.5.0", loginom: ">=7.4.2" },
  needs: { internet: false, loginom: true },
  version: "1.2.0",
}

type Build = Parameters<typeof buildCatalog>[0]

export const scenario = {
  id: "profile-tables",
  version: presets.version,
  name: "Профилирование таблиц.lgp",
  readme: "# Профилирование\nПоказывает распределения и типы полей.\n",
}

export function testCatalog(historyFile: string, scenarioBytes?: Uint8Array) {
  const signers = {
    root: signer(),
    timestamp: signer(),
    snapshot: signer(),
    targets: signer(),
    loginom: signer(),
    verified: signer(),
    community: signer(),
    revocations: signer(),
  }
  const backupRootKey = signer().publicKey
  const entries: Build["entries"][number][] = [
    {
      tier: "loginom",
      item: {
        ...presets,
        id: "describe-metrics",
        kind: "skill",
        title: "Описать показатели",
        summary: "Подготовит пояснения к показателям отчёта.",
        description: "Разберёт формулы и соберёт словарь показателей.",
        publisher: "Loginom",
      },
      files: { "SKILL.md": Buffer.from("Explain the report measures.") },
    },
    {
      tier: "verified",
      item: {
        ...presets,
        id: "check-sales",
        kind: "action",
        title: "Проверить сценарий продаж",
        summary: "Проверит шаги обработки продаж и покажет расхождения.",
        description: "Подготовит отчёт о проверке правил отбора и группировки продаж.",
        publisher: "Мария Соколова",
        needs: { ...presets.needs, adapter: "review" },
        review: {
          date: "2026-11-18",
          reviewer: "М. Орлова",
          permissions: true,
          visibleText: true,
          files: true,
          example: true,
        },
      },
      files: { "action.json": Buffer.from('{"adapter":"review"}') },
    },
    {
      tier: "verified",
      item: {
        ...presets,
        id: "review-columns",
        kind: "skill",
        title: "Проверить структуру таблицы",
        summary: "Подскажет, как проверить столбцы таблицы.",
        description: "Поможет проверить типы и названия столбцов перед анализом.",
        publisher: "Мария Соколова",
        review: {
          date: "2026-11-18",
          reviewer: "М. Орлова",
          permissions: true,
          visibleText: true,
          files: true,
          example: true,
        },
      },
      files: { "SKILL.md": Buffer.from("# Review columns\nCheck types and column names.\n") },
    },
    {
      tier: "community",
      item: {
        ...presets,
        id: "clean-data",
        kind: "skill",
        title: "Проверить качество данных",
        summary: "Поможет найти пропуски и дубликаты в таблице.",
        description: "Предложит план проверки качества данных и пояснит, как читать результат.",
        publisher: "Сообщество аналитиков",
      },
      files: {
        "SKILL.md": Buffer.from("# Проверка качества\nПроверьте пропуски и дубликаты\u200b.\n<!-- HUB_REVIEW_COMMENT -->\nСм. references/checklist.txt.\n"),
        "references/checklist.txt": Buffer.from("HUB_REFERENCE_ORIGINAL\nСначала посчитайте пропуски.\n"),
      },
    },
  ]
  if (scenarioBytes) {
    entries.push({
      tier: "loginom",
      item: {
        ...presets,
        id: scenario.id,
        kind: "scenario",
        title: "Профилирование таблиц",
        summary: "Готовый пакет для анализа таблиц.",
        description: "Профиль полей, распределения и сводка по типам данных.",
        publisher: "Loginom",
      },
      files: { "README.md": Buffer.from(scenario.readme), [scenario.name]: scenarioBytes },
    })
  }
  const build = (version: number, patch: Partial<Build> & { foreignVerifiedKey?: boolean } = {}) =>
    buildCatalog({
      entries,
      historyFile,
      revoked: [],
      signers: patch.foreignVerifiedKey
        ? { ...signers, verified: { ...signers.verified, sign: signers.community.sign } }
        : signers,
      backupRootKey,
      version,
      ...patch,
    })

  return Object.assign(build, {
    entries,
    async rotateRoot(version: number, rotateOnlineKeys = false) {
      const current = Metadata.fromJSON(MetadataKind.Root, JSON.parse(Buffer.from((await build(1)).root).toString()))
      const rootSigner = signer()
      const next = await build(version, {
        signers: {
          ...signers,
          root: rootSigner,
          ...(rotateOnlineKeys ? { timestamp: signer(), snapshot: signer() } : {}),
        },
      })
      const template = Metadata.fromJSON(MetadataKind.Root, JSON.parse(Buffer.from(next.root).toString()))
      const rotated = Metadata.fromJSON(MetadataKind.Root, {
        signed: { ...template.signed.toJSON(), version: 2 },
        signatures: [],
      })
      rotated.sign(
        (bytes) =>
          new Signature({
            keyID: template.signed.roles.root.keyIDs[0],
            sig: Buffer.from(rootSigner.sign(bytes)).toString("hex"),
          }),
      )
      rotated.sign(
        (bytes) =>
          new Signature({
            keyID: current.signed.roles.root.keyIDs[0],
            sig: Buffer.from(signers.root.sign(bytes)).toString("hex"),
          }),
        true,
      )

      const root = Buffer.from(JSON.stringify(rotated.toJSON()))
      next.files.set("metadata/2.root.json", root)
      return { root, files: next.files }
    },
  })
}
