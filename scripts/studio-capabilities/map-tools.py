#!/usr/bin/env python3
import argparse
import csv
import json
import os
import posixpath
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import unquote


FIELDS = "id area status priority fail_count pr sha regression_sha prev_status issue_id defect_class".split()
AREAS = {
    "Пакеты и модули": "packages-modules",
    "Хранилище": "storage",
    "Поле сценария": "scenario-canvas",
    "Переменные и области действия": "variables",
    "Подключения и интеграция": "connections",
    "Визуализаторы и отчёты": "visualizers",
    "Планировщик": "scheduler",
    "Совместная работа": "collaboration",
    "Администрирование": "administration",
}
CARD_ID = r"[A-Z]+-[0-9]+"
CARD_ROW = re.compile(r"\*\*(" + CARD_ID + r")\*\*")
CARD_HEADING = re.compile(r"^#{1,6} (" + CARD_ID + r")(?=$|[\s:—])", re.MULTILINE)
STATUSES = {"Поддержано", "Частично", "Подтверждённый пробел", "Не проверено", "В очереди",
            "Кандидат", "Принято", "Отложено"}
DEFECT_CLASSES = {"-", "DEFECT_DATA_LOSS", "DEFECT_SYSTEM"}
ISSUE_ID = re.compile(r"\bLAB-[0-9]+\b")
PRIVATE_TRACKER = re.compile(r"https?://[^/\s<>()]+/lab/issues/[^\s<>()\]`|]+", re.IGNORECASE)
HTTP_PATH = re.compile(r"https?://[^/\s<>()`|?#]+(/[^\s<>()\[\]`|?#]*)", re.IGNORECASE)
TRACKER_PATH = re.compile(r"/lab/(?:issues|squads|agents|runtimes|projects|tasks|workspaces)(?:/|$)", re.IGNORECASE)
REFERENCE = re.compile(r"\[([^\]\n]+)\]\[([^\]\n]+)\]")
REFERENCE_DEFINITION = re.compile(r"^\[([^\]\n]+)\]: (\S+).*", re.MULTILINE)

SCALES = (
    ("Подтверждено", "Противоречие", "Заблокировано", "Не исследовано"),
    ("Требуется", "Покрывается другим способом", "Не требуется", "Требует решения"),
    ("Подтверждено", "Реализовано по коду", "Частично", "Подтверждённый пробел", "Не установлено"),
)
SOURCE = re.compile(r"\b(?:[AEKNRPFUWC]\d+|LAB-\d+)\b")
AGENT_SOURCE = re.compile(r"\b(?:[AK]\d+|LAB-\d+)\b")
SYNTHETIC_E9 = re.compile(r"\bE9\d{3}\b")
DRAFT_BOILERPLATE = re.compile(r"(?:Исходное состояние «|Наблюдение Studio «|по шагу «|Ожидание замороженной программы)")
PROCESS_JARGON = re.compile(r"(?:\b(?:TODO|TBD|FIXME)\b|(?<![А-Яа-яЁё])на этапе [0-9]+\b)", re.IGNORECASE)
DECISION = re.compile(r"(?:kit decision [a-z0-9][a-z0-9-]*|docs/intent/[\w-]+\.md#[\w-]+|LAB-\d+#[\w-]+)")
EFFECTS = {"Память пакета", "Внешний эффект", "Хранилище сервера", "Состояние сервера", "Локальный профиль"}

SUMMARY = "Компонент|Строк|Studio П/Пр/З/Н|Цель Т/Д/И/Р|Агент П/К/Ч/Пб/Н"
SHARED = "Общие действия|Основание|Агент"
FLAT_ACTION = re.compile(r"^\|\s*([A-Z]+-[0-9]+)\s*\|", re.M)
ACTION = "ID|Условие|Действие|Результат|Studio|Цель|Агент|Основание|Переход|Связь|Общее действие"
MATRIX = "№|Состояние|Действия|Пояснение"
TECH = "Действия|Наблюдение|Как проверить|Основание|Эффект|Просьбы"
DOM_CONTROLS = "Область / диалог|Контрол / назначение|data-tid / ExtJS-класс|Механика чтения и изменения"
DOM_PASSPORT_HEADING = re.compile(r"^## Паспорт DOM / ExtJS\b", re.MULTILINE)
HEADING_LINK_OR_CODE = re.compile(
    r"(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)|\[((?:(?<!`)(`+)(?!`).+?(?<!`)\3(?!`)|[^\]`\n])+)\]\([^)\n]+\)"
)
REF_DEF = re.compile(
    r"^ {0,3}\[([^\]\n]+)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:\"[^\"\n]*\"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*$",
    re.MULTILINE,
)
LINK_OR_CODE = re.compile(
    r"(?<!`)(?P<code_ticks>`+)(?!`).+?(?<!`)(?P=code_ticks)(?!`)"
    r"|(?<!!)\[(?P<label>(?:(?<!`)(?P<lbl_ticks>`+)(?!`).+?(?<!`)(?P=lbl_ticks)(?!`)|[^\]`\n])+)\]"
    r"(?:"
    r"\((?P<inline>[^)\s]+)(?:\s+(?:\"[^\"\n]*\"|'[^'\n]*'))?\)"
    r"|\[(?P<ref>[^\]\n]*)\](?!\()"
    r")?"
)
HEADING_CODE_OR_TEXT = re.compile(r"(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)|([^`]+)")
UNDERSCORE_EMPHASIS = re.compile(r"(?<!\w)(___|__|_)(?=\S)(.+?)(?<=\S)\1(?!\w)")


def migrate(source, directory):
    markdown = without_private_links(source.read_text(encoding="utf-8"))
    references = {match[1]: match[0] for match in REFERENCE_DEFINITION.finditer(markdown)}
    sections = re.split(r"^## ([^\n]+)\n", markdown, flags=re.MULTILINE)
    rows = []
    area_files = {}
    for title, body in zip(sections[1::2], sections[2::2]):
        if title not in AREAS:
            raise ValueError(f"unknown area heading: {title}")
        area = AREAS[title]
        if area in area_files:
            raise ValueError(f"duplicate area heading: {title}")
        rows.extend(legacy_rows(area, body))
        defined = {match[1] for match in REFERENCE_DEFINITION.finditer(body)}
        shared = dict.fromkeys(match[2] for match in REFERENCE.finditer(body) if match[2] not in defined)
        area_markdown = f"# {title}\n{body.rstrip()}\n"
        if shared:
            area_markdown += "\n" + "\n".join(references[name] for name in shared) + "\n"
        area_files[area] = re.sub(r"(?:(?<=\]\()|(?<=\]: ))(?=\.\.?/)", "../", area_markdown)
    if not rows:
        raise ValueError("no cards found in source map")
    areas_path = directory / "areas"
    areas_path.mkdir(parents=True, exist_ok=True)
    for area, markdown in area_files.items():
        (areas_path / f"{area}.md").write_text(markdown, encoding="utf-8")
    with (directory / "index.tsv").open("w", encoding="utf-8", newline="") as index:
        writer = csv.writer(index, delimiter="\t", lineterminator="\n")
        writer.writerow(FIELDS)
        writer.writerows(rows)


def without_private_links(markdown):
    def issue_label(label, url):
        issue = ISSUE_ID.search(url)
        return f"{label} ({issue[0]})" if issue and not ISSUE_ID.search(label) else label

    definitions = {match[1]: match[2] for match in REFERENCE_DEFINITION.finditer(markdown)
                   if PRIVATE_TRACKER.fullmatch(match[2])}
    for match in REFERENCE.finditer(markdown):
        if match[2] in definitions and (issue := ISSUE_ID.search(match[1])):
            definitions[match[2]] = issue[0]
    markdown = REFERENCE_DEFINITION.sub(lambda match: "" if match[1] in definitions else match[0], markdown)
    markdown = REFERENCE.sub(
        lambda match: issue_label(match[1], definitions[match[2]]) if match[2] in definitions else match[0], markdown
    )
    markdown = re.sub(r"\[([^\]\n]+)\]\((" + PRIVATE_TRACKER.pattern + r")\)",
                      lambda match: issue_label(match[1], match[2]), markdown, flags=re.IGNORECASE)
    markdown = PRIVATE_TRACKER.sub(lambda match: issue[0] if (issue := ISSUE_ID.search(match[0]))
                                   else "ссылка на карточку", markdown)
    # The test endpoint in CONN-10 is a private address independent of the tracker.
    return re.sub(r"https?://[^/\s`]+(?=/lab3204manual\b)", "https://example.invalid", markdown)


def legacy_rows(area, markdown):
    priority_default = "2" if area in {"storage", "scheduler", "administration"} else "-"
    sections = re.split(r"^### ([^\n]+)\n", markdown, flags=re.MULTILINE)
    for title, content in zip([""] + sections[1::2], sections[::2]):
        vertical_id = re.match(CARD_ID + r"\b", title)
        section_status = re.search(r"^Для строк ниже статус (\*\*[^*]+\*\*)", content, re.MULTILINE)
        default_status = section_status[1] if section_status else ""
        status_column = None
        card = {}
        for line in content.splitlines():
            if not line.startswith("|"):
                continue
            cells = [cell.strip() for cell in line.strip("|").split("|")]
            if vertical_id:
                card[cells[0]] = cells[1]
            elif cells[0] == "ID и просьба":
                status_column = next((i for i, cell in enumerate(cells) if cell.startswith("Статус")), None)
            elif match := CARD_ROW.match(cells[0]):
                status = cells[status_column] if status_column is not None else default_status
                yield legacy_row(match[1], area, status, priority_default)
        if vertical_id:
            yield legacy_row(vertical_id[0], area, card.get("Статус", ""), priority_default, card.get("Учёт", ""))


def legacy_row(card_id, area, text, priority_default, evidence=""):
    match = re.match(r"\*\*([^*]+)\*\*(?:, ([12])\b|\. Приоритет \*\*([12])\*\*)?", text)
    if not match:
        raise ValueError(f"missing status for {card_id}")
    pr = re.search(r"https://github\.com/[^/]+/[^/]+/pull/([0-9]+)", evidence)
    sha = re.search(r"SHA слияния.*?`([0-9a-f]{40})`", evidence)
    failure = re.search(r"Отказов приёмки — ([0-9]+)", evidence)
    issue = re.search(r"(LAB-[0-9]+) — независимая приёмка", evidence)
    return (card_id, area, match[1], match[2] or match[3] or priority_default, failure[1] if failure else "0",
            pr[1] if pr else "-", sha[1] if sha else "-", "-", "-", issue[1] if issue else "-", "-")


def index_rows(index):
    lines = index.splitlines()
    if not lines or lines[0].split("\t") != FIELDS:
        raise ValueError("index.tsv: invalid header")
    rows = {}
    for line_number, line in enumerate(lines[1:], 2):
        cells = line.split("\t")
        if len(cells) != len(FIELDS):
            raise ValueError(f"index.tsv:{line_number}: expected {len(FIELDS)} columns")
        row = dict(zip(FIELDS, cells))
        constraints = {
            "id": re.fullmatch(CARD_ID, row["id"]),
            "area": row["area"] in AREAS.values(),
            "status": row["status"] in STATUSES,
            "priority": row["priority"] in {"-", "1", "2"},
            "fail_count": re.fullmatch(r"[0-9]+", row["fail_count"]),
            "pr": re.fullmatch(r"-|[1-9][0-9]*", row["pr"]),
            "sha": re.fullmatch(r"-|[0-9a-f]{7,64}", row["sha"]),
            "regression_sha": re.fullmatch(r"-|[0-9a-f]{7,64}", row["regression_sha"]),
            "prev_status": row["prev_status"] in STATUSES | {"-", "REGRESSION_DEFECT"},
            "issue_id": row["issue_id"] == "-" or ISSUE_ID.fullmatch(row["issue_id"]),
            "defect_class": row["defect_class"] in DEFECT_CLASSES,
        }
        for field, valid in constraints.items():
            if not valid:
                raise ValueError(f"index.tsv:{line_number}: invalid {field}")
        if row["id"] in rows:
            raise ValueError(f"index.tsv:{line_number}: duplicate ID {row['id']}")
        rows[row["id"]] = row
    return list(rows.values())


def lint(files, previous, frozen_ids=None, require_dom_passport=()):
    if "index.tsv" not in files:
        raise ValueError("missing index.tsv")
    areas = {}
    for name, content in files.items():
        if any(TRACKER_PATH.match(unquote(path.rstrip("?!.,:*_~"))) for path in HTTP_PATH.findall(content)):
            raise ValueError(f"{name}: private tracker URL")
        if name.startswith("areas/") and name.endswith(".md"):
            card_ids = set(CARD_HEADING.findall(content))
            card_ids.update(match[1] for line in content.splitlines() if line.startswith("|")
                            if (match := CARD_ROW.match(line[1:].lstrip())))
            areas[name] = card_ids
    requests = index_rows(files["index.tsv"])
    for row in requests:
        name = f"areas/{row['area']}.md"
        if row["id"] not in areas.get(name, ()):
            raise ValueError(f"missing {row['id']} in {name}")

    request_ids = {row["id"] for row in requests}
    known_ids = (frozen_ids | {key for kind, key in previous if kind == "action"}) if frozen_ids is not None else None
    action_ids = lint_components(files, request_ids, known_ids, require_dom_passport)
    expected_previous = previous | ({("action", key) for key in frozen_ids} if frozen_ids is not None else set())
    current = {("request", key) for key in request_ids} | {("action", key) for key in action_ids}
    if action_ids:
        current.add(("format", "components"))
    elif ("format", "components") in expected_previous:
        raise ValueError("возврат к плоскому формату")
    for path, content in files.items():
        if re.fullmatch(r"components/[^/]+\.md", path):
            current.update(("action", key) for key in FLAT_ACTION.findall(content))
    for kind, key in sorted(expected_previous - current):
        raise ValueError(f"{kind}: утрачен {key}")


def table(files, path, header, optional=False):
    if path not in files:
        raise ValueError(f"{path}: нет страницы")
    names = header.split("|")
    rows = []
    active = False
    separator = False
    fence = ""
    for number, line in enumerate(files[path].splitlines(), 1):
        boundary = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)", line)
        if boundary:
            marker, suffix = boundary.groups()
            if fence:
                if marker.startswith(fence) and not suffix.strip(" \t"):
                    fence = ""
                continue
            if marker[0] == "~" or "`" not in suffix:
                fence = marker
        if fence or not line.startswith("|"):
            active = False
            continue
        text = line.rstrip()
        cells = [x.strip() for x in re.split(r"(?<!\\)\|", text[1:-1] if text.endswith("|") else text[1:])]
        if cells == names:
            if not text.endswith("|"):
                raise ValueError(f"{path}:{number}: неверная шапка")
            active = separator = True
            continue
        if not active:
            continue
        if not text.endswith("|") or len(cells) != len(names) or not all(cells):
            raise ValueError(f"{path}:{number}: пустая ячейка или неверное число полей")
        if separator:
            if not all(re.fullmatch(r":?-{3,}:?", cell) for cell in cells):
                raise ValueError(f"{path}:{number}: неверный разделитель")
            separator = False
            continue
        rows.append(cells)
    if not rows and not optional:
        raise ValueError(f"{path}: нет таблицы {names[0]}")
    return rows


def observations(key, evidence):
    # Словари журналов первого пилота. Новые наблюдения имеют префикс E.
    limits = {"REST": {"U": 37, "P": 10, "F": 33, "C": 3}, "XSD": {"R": 16}}
    component = key.split("-")[0]
    found = set()
    for code, first, last in re.findall(r"\b([EFUPRC])(\d+)(?:[–-]\1?(\d+))?\b", evidence):
        start, end = int(first), int(last or first)
        if not 0 < start <= end:
            raise ValueError(f"{key}: неверный диапазон наблюдений")
        if code != "E" and end > limits.get(component, {}).get(code, 0):
            continue
        for number in range(start, end + 1):
            if component == "CHART" and code == "E" and number in {82, 83, 84, 90}:
                continue
            found.add((code, number))
            if len(found) >= 2:
                return found
    if key == "XSD-60" and "[CONN-11][conn]" in evidence:
        found.add(("CONN", 11))
    return found


def has_blocker(text):
    return bool(re.search(r"Причина — \S.+Продолжить — \S", text))


def strip_fences(markdown):
    out = []
    fence = ""
    for line in markdown.splitlines():
        boundary = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)", line)
        if boundary:
            marker, suffix = boundary.groups()
            if fence:
                if marker.startswith(fence) and not suffix.strip(" \t"):
                    fence = ""
                continue
            if marker[0] == "~" or "`" not in suffix:
                fence = marker
                continue
        if not fence:
            out.append(line)
    return "\n".join(out)


def heading_slugs(markdown):
    seen = Counter()
    slugs = set()
    for title in re.findall(r"^#{1,6}\s+(.+?)\s*#*$", strip_fences(markdown), flags=re.MULTILINE):
        text = HEADING_LINK_OR_CODE.sub(lambda m: m.group(0) if m.group(1) else m.group(2), title)
        clean = HEADING_CODE_OR_TEXT.sub(
            lambda m: m.group(2) if m.group(1) else UNDERSCORE_EMPHASIS.sub(r"\2", m.group(3)),
            text,
        )
        clean = re.sub(r"[^\w\s-]", "", clean.strip().lower(), flags=re.UNICODE)
        base = clean.replace(" ", "-")
        count = seen[base]
        seen[base] += 1
        slugs.add(base if count == 0 else f"{base}-{count}")
    return slugs


def has_substantive_text(body):
    for line in body.splitlines():
        raw = line.strip()
        if not raw or raw.startswith("|"):
            continue
        stripped = raw.lstrip("-*•").strip()
        if stripped and stripped not in {"-", "—"}:
            return True
    return False


def validate_dom_passport(files, path):
    prose = strip_fences(files[path])
    match = DOM_PASSPORT_HEADING.search(prose)
    if not match:
        return False
    rest = prose[match.end():]
    next_h2 = re.search(r"^## ", rest, flags=re.MULTILINE)
    section = rest[:next_h2.start()] if next_h2 else rest
    parts = re.split(r"^### ([^\n]+)\n?", section, flags=re.MULTILINE)
    subsections = [(title.strip(), body) for title, body in zip(parts[1::2], parts[2::2])]
    stand = next((body for title, body in subsections if title.startswith("Конфигурация стенда и политики")), None)
    if stand is None or not has_substantive_text(stand):
        raise ValueError(f"{path}: Паспорт DOM / ExtJS: отсутствует или пуст подраздел «Конфигурация стенда и политики»")
    controls = next((body for title, body in subsections if title.startswith("Контролы и селекторы")), None)
    if controls is None:
        raise ValueError(f"{path}: Паспорт DOM / ExtJS: отсутствует подраздел «Контролы и селекторы»")
    rows = table({path: controls}, path, DOM_CONTROLS)
    for row in rows:
        if any(cell in {"-", "—"} for cell in row):
            raise ValueError(f"{path}: Паспорт DOM / ExtJS: заглушка в строке контролов ({row[1]})")
        if any(DRAFT_BOILERPLATE.search(cell) for cell in row):
            raise ValueError(f"{path}: Паспорт DOM / ExtJS: черновая обёртка в строке контролов ({row[1]})")
    mechanics = next((body for title, body in subsections if title.startswith("Опасные механики")), None)
    if mechanics is None or not has_substantive_text(mechanics):
        raise ValueError(f"{path}: Паспорт DOM / ExtJS: отсутствует или пуст подраздел «Опасные механики»")
    return True


def validate_internal_links(files, page_path, slugs_cache):
    prose = strip_fences(files[page_path])
    refs = {}
    for label, target in REF_DEF.findall(prose):
        refs.setdefault(re.sub(r"\s+", " ", label.strip()).lower(), target)
    body = REF_DEF.sub("", prose)
    for match in LINK_OR_CODE.finditer(body):
        label = match.group("label")
        if not label:
            continue
        target = match.group("inline")
        if target is None:
            ref = match.group("ref")
            ref_key = re.sub(r"\s+", " ", (ref if ref else label).strip()).lower()
            target = refs.get(ref_key)
        if target and target.startswith("<") and target.endswith(">"):
            target = target[1:-1]
        if not target or target.startswith(("http://", "https://", "mailto:")):
            continue
        file_part, _, frag = target.partition("#")
        dest = page_path if not file_part else posixpath.normpath(posixpath.join(posixpath.dirname(page_path), file_part))
        if dest.startswith(".."):
            continue
        if dest not in files:
            raise ValueError(f"{page_path}: битая ссылка или якорь ({target})")
        if frag and not re.fullmatch(r"L\d+(?:-L\d+)?", frag):
            if dest not in slugs_cache:
                slugs_cache[dest] = heading_slugs(files[dest])
            if unquote(frag).lower() not in slugs_cache[dest]:
                raise ValueError(f"{page_path}: битая ссылка или якорь ({target})")


def validate_action(path, row, by_id):
    key, _, _, result, studio, target, agent, evidence, _, link, _ = row
    if not re.fullmatch(CARD_ID, key) or key in by_id:
        raise ValueError(f"{path}: неверный ID или повтор {key}")
    if any(row[i] not in scale for i, scale in enumerate(SCALES, 4)):
        raise ValueError(f"{path}: {key}: оценка")
    if studio == "Не исследовано":
        raise ValueError(f"{path}: {key}: черновик")
    if studio == "Заблокировано" and not has_blocker(result):
        raise ValueError(f"{path}: {key}: укажите причину и условие")
    if target == "Не требуется" and not DECISION.fullmatch(link):
        raise ValueError(f"{path}: {key}: нужно решение владельца")
    if target == "Покрывается другим способом" and not re.fullmatch(CARD_ID, link):
        raise ValueError(f"{path}: {key}: нужна связь с результатом")
    seen = observations(key, evidence)
    if not seen and not SOURCE.search(evidence):
        raise ValueError(f"{path}: {key}: нет основания")
    if studio == "Подтверждено" and not seen:
        raise ValueError(f"{path}: {key}: нужно наблюдение Studio")
    if studio == "Противоречие" and len(seen) < 2:
        raise ValueError(f"{path}: {key}: нужны два наблюдения")
    if agent != "Не установлено" and not AGENT_SOURCE.search(evidence):
        raise ValueError(f"{path}: {key}: нет основания оценки агента (A/K/LAB)")
    if (target == "Требуется" and link != "—") or (target == "Требует решения" and link in {"-", "—"}):
        raise ValueError(f"{path}: {key}: неверная связь")
    if SYNTHETIC_E9.search(evidence):
        raise ValueError(f"{path}: {key}: запрещённый черновой код E9xxx")
    if any(DRAFT_BOILERPLATE.search(cell) for cell in row[1:4]):
        raise ValueError(f"{path}: {key}: черновая обёртка текста")
    by_id[key] = row


def totals(folder, rows):
    return [folder, str(len(rows))] + [
        "/".join(str(sum(row[i] == label for row in rows)) for label in scale)
        for i, scale in enumerate(SCALES, 4)
    ]


def references(text, allowed, groups, where):
    result = set()
    for part in text.split(", "):
        if part in groups:
            result.update(groups[part])
        elif part in allowed:
            result.add(part)
        else:
            span = re.fullmatch(r"([A-Z]+-)(\d+)–(?:\1)?(\d+)", part)
            if not span or not 0 < int(span[2]) <= int(span[3]) < int(span[2]) + len(allowed):
                raise ValueError(f"{where}: неверная ссылка {part}")
            result.update(f"{span[1]}{n:02d}" for n in range(int(span[2]), int(span[3]) + 1))
    if not result <= allowed:
        raise ValueError(f"{where}: пропуск в диапазоне {text}")
    return result


def lint_components(files, requests, known_ids=None, require_dom_passport=()):
    folders = sorted({p.split("/")[1] for p in files if p.startswith("components/") and p.count("/") >= 2})
    if not folders:
        if require_dom_passport:
            raise ValueError(f"--require-dom-passport: нет каталогов компонентов ({', '.join(require_dom_passport)})")
        return set()
    required_dom = set(require_dom_passport)
    unknown_dom = sorted(name for name in required_dom if name != "all" and name not in folders)
    if unknown_dom:
        raise ValueError(f"--require-dom-passport: неизвестный компонент ({', '.join(unknown_dom)})")
    by_id = {}
    components = {}
    summary = []
    slugs_cache = {}
    for folder in folders:
        path = f"components/{folder}/actions.md"
        components[folder] = table(files, path, ACTION)
        triples = {}
        for row in components[folder]:
            validate_action(path, row, by_id)
            if row[10] == "—":
                triple = tuple(re.sub(r"\s+", " ", cell.strip().lower()) for cell in row[1:4])
                if triple in triples:
                    raise ValueError(f"{path}: {row[0]}: дубль текста с {triples[triple]}")
                triples[triple] = row[0]
    for key, row in by_id.items():
        if row[10] != "—":
            if known_ids is not None and key not in known_ids:
                raise ValueError(f"{key}: новый локальный дубль общего действия {row[10]} — перенести в таблицу применимости README.md")
            main = by_id.get(row[10])
            if not main or main[10] != "—" or main[4:6] != row[4:6] or main[9] != row[9]:
                raise ValueError(f"{key}: неверная общая связь или расхождение оценок")
        if row[5] == "Покрывается другим способом":
            target = by_id.get(row[9])
            if not target or target[5] != "Требуется" or target[10] != "—":
                raise ValueError(f"{key}: связь ведёт не к самостоятельному действию")
    main_ids = {key for key, row in by_id.items() if row[10] == "—"}
    for folder, rows in components.items():
        prefix = f"components/{folder}/"
        for page in ("README.md", "actions.md", "technical.md"):
            page_path = prefix + page
            if page_path in files:
                prose = strip_fences(files[page_path])
                jargon = PROCESS_JARGON.search(prose)
                if jargon:
                    raise ValueError(f"{page_path}: служебная пометка или черновой маркер ({jargon.group(0)})")
                validate_internal_links(files, page_path, slugs_cache)
        readme = prefix + "README.md"
        ids = {row[0] for row in rows}
        shared = set()
        for names, evidence, agent in table(files, readme, SHARED, optional=True):
            links = references(names, main_ids - ids, {}, f"{readme}: общая связь")
            if links & shared or not re.search(r"\bE0*[1-9]\d*\b", evidence):
                raise ValueError(f"{readme}: повтор или нет местного наблюдения")
            if agent not in (*SCALES[2], "По общей строке"):
                raise ValueError(f"{readme}: неверная оценка применимости")
            if agent != "Не установлено" and not AGENT_SOURCE.search(evidence):
                raise ValueError(f"{readme}: нет местного основания оценки агента")
            shared.update(links)
        groups = {}
        for row in rows:
            groups.setdefault(row[8], set()).add(row[0])
        diagrams = "\n".join(re.findall(r"```mermaid[ \t]*\n(.*?)```", files[readme], re.S))
        diagrams = re.sub(r"^[ \t]*%%.*$", "", diagrams, flags=re.MULTILINE)
        keys = re.findall(r'(?:\|\s*"?|-->\s*\w+\s*:\s*"?)(T\d+)\s+', diagrams)
        keys += re.findall(r'(?:\["|state\s+")(S\d+)\s+', diagrams)
        if len(keys) != len(set(keys)) or set(keys) != set(groups):
            raise ValueError(f"{readme}: переходы и состояния")
        matrix = table(files, readme, MATRIX)
        if sorted(row[0] for row in matrix) != [f"{n:02}" for n in range(1, 16)]:
            raise ValueError(f"{readme}: матрица 01–15")
        covered = set()
        for number, state, names, detail in matrix:
            refs = set() if names == "—" else references(names, ids | shared, groups, f"{readme}: матрица {number}")
            covered.update(refs)
            studied = {k for k in refs if by_id[k][4] != "Заблокировано"}
            if ((state == "Изучено" and refs and studied == refs)
                or (state == "Неприменимо" and not refs and detail not in {"-", "—"})
                or (state == "Заблокировано" and not studied and has_blocker(detail))
                or (state == "Частично" and studied and studied != refs and has_blocker(detail))):
                continue
            raise ValueError(f"{readme}: матрица {number}")
        if covered != ids | shared:
            raise ValueError(f"{readme}: матрица не охватывает {sorted((ids | shared) - covered)}")
        tech = prefix + "technical.md"
        noted = set()
        local_agent = set()
        for names, fact, method, evidence, effect, links in table(files, tech, TECH, optional=not ids & main_ids):
            refs = references(names, ids, groups, f"{tech}: технические сведения")
            noted.update(refs)
            if fact.startswith("Агент — "):
                local_agent.update(k for k in refs if by_id[k][6] == "Не установлено" or AGENT_SOURCE.search(evidence))
            if (not SOURCE.search(evidence) or fact in {"-", "—"} or method in {"-", "—"}
                or SYNTHETIC_E9.search(evidence)
                or DRAFT_BOILERPLATE.search(fact) or DRAFT_BOILERPLATE.search(method)
                or (effect not in {"Нет", "Не установлено"} and not set(effect.split(", ")) <= EFFECTS)
                or (links != "—" and not set(links.split(", ")) <= requests)):
                raise ValueError(f"{tech}: технические сведения для {names}")
            if len(refs) == 1 and names in by_id:
                act_row = by_id[names]
                cond, act, res = act_row[1].strip(), act_row[2].strip(), act_row[3].strip()
                if fact in {f"{cond}. {res}", f"{cond.rstrip('.')}. {res}"}:
                    raise ValueError(f"{tech}: {names}: склейка условия и результата")
                if method in {act, f"{act}.", f"{act.rstrip('.')}."}:
                    raise ValueError(f"{tech}: {names}: повтор действия в способе проверки")
        if (ids & main_ids) - noted:
            raise ValueError(f"{tech}: технические сведения отсутствуют для {sorted((ids & main_ids) - noted)}")
        has_passport = validate_dom_passport(files, tech)
        if ("all" in required_dom or folder in required_dom) and not has_passport:
            raise ValueError(f"{tech}: отсутствует раздел «Паспорт DOM / ExtJS»")
        for row in rows:
            common = row[10]
            if common != "—" and row[6] != by_id[common][6] and (common in ids or row[0] not in local_agent):
                raise ValueError(f"{row[0]}: необоснованное расхождение оценок агента")
        expected = totals(folder, rows)
        if table(files, readme, SUMMARY) != [expected]:
            raise ValueError(f"{readme}: сводка")
        summary.append(expected)
    unique = [by_id[key] for key in main_ids if by_id[key][5] != "Покрывается другим способом"]
    summary.append(["Уникальные", str(len(unique)), "—", "—", "—"])
    if sorted(table(files, "map.md", SUMMARY)) != sorted(summary):
        raise ValueError("map.md: сводка")
    allowed = {f"components/{folder}/{page}" for folder in folders
               for page in ("README.md", "actions.md", "technical.md")}
    for path in files:
        if path.startswith("components/") and path not in allowed:
            raise ValueError(f"{path}: лишний файл")
    return set(by_id)


def git(*args, check=True):
    return subprocess.run(["git", *args], capture_output=True, check=check)


def map_repository(directory):
    for parent in (directory, *directory.parents):
        marker = parent / ".git"
        # Пустой каталог .git сам по себе не содержит истории.
        if os.path.lexists(marker) and (not marker.is_dir() or any(marker.iterdir())):
            return parent
    return None


def staged_files(root, prefix):
    if root is None:
        raise ValueError("--staged: каталог карты вне репозитория Git")
    entries = git("-C", root, "--literal-pathspecs", "ls-files", "--stage", "-z", "--", prefix).stdout
    files = {}
    for entry in entries.split(b"\0")[:-1]:
        metadata, raw_path = entry.split(b"\t", 1)
        mode, sha, stage = metadata.split()
        name = Path(os.fsdecode(raw_path)).relative_to(prefix).as_posix()
        if stage != b"0" or mode not in {b"100644", b"100755"}:
            raise ValueError(f"{name}: expected a regular staged file")
        files[name] = git("-C", root, "cat-file", "blob", sha.decode("ascii")).stdout.decode("utf-8", errors="replace")
    return files


def preserved_ids(root, prefix):
    if root is None:
        return set()
    head = git("-C", root, "rev-parse", "--verify", "--quiet", "HEAD", check=False)
    if head.returncode == 1:
        # Только ещё не созданная ветка имеет допустимый HEAD без коммита.
        git("-C", root, "symbolic-ref", "HEAD")
        return set()
    head.check_returncode()
    entries = git("-C", root, "--literal-pathspecs", "ls-tree", "-r", "-z", head.stdout.strip(),
                  "--", prefix / "index.tsv", prefix / "components").stdout
    result = set()
    for entry in entries.split(b"\0")[:-1]:
        metadata, raw = entry.split(b"\t", 1)
        path = Path(os.fsdecode(raw)).relative_to(prefix).as_posix()
        if path != "index.tsv" and not re.fullmatch(r"components/(?:[^/]+\.md|[^/]+/actions\.md)", path):
            continue
        content = git("-C", root, "cat-file", "blob", metadata.split()[2]).stdout.decode("utf-8", errors="replace")
        if path == "index.tsv":
            result.update(("request", line.split("\t", 1)[0]) for line in content.splitlines()[1:] if line)
        elif path.endswith("/actions.md"):
            result.add(("format", "components"))
            result.update(("action", row[0]) for row in table({path: content}, path, ACTION))
        else:
            result.update(("action", key) for key in FLAT_ACTION.findall(content))
    return result


def regression_candidates(directory, rows, last_merge):
    accepted = [row for row in rows if row["status"] == "Принято"]
    if last_merge is not None:
        cutoff = git("-C", directory, "rev-parse", "--verify", "--quiet", "--end-of-options",
                     f"{last_merge}^{{commit}}", check=False)
        if cutoff.returncode != 0:
            raise ValueError("unknown loginom merge SHA")
    elif any(row["sha"] != "-" for row in accepted):
        cutoff = git("-C", directory, "log", "--first-parent", "--merges", "-1", "--format=%H",
                     "refs/remotes/origin/loginom", "--", check=False)
        if cutoff.returncode != 0:
            raise ValueError("cannot resolve origin/loginom")
    else:
        return accepted
    sha = cutoff.stdout.decode("ascii").strip()
    candidates = []
    for row in accepted:
        if row["sha"] != "-":
            if sha:
                ancestry = git("-C", directory, "merge-base", "--is-ancestor", row["sha"], sha, check=False)
                if ancestry.returncode == 0:
                    continue
                if ancestry.returncode != 1:
                    raise ValueError(f"cannot verify accepted commit for {row['id']}")
            else:
                commit = git("-C", directory, "rev-parse", "--verify", "--quiet", "--end-of-options",
                             f"{row['sha']}^{{commit}}", check=False)
                if commit.returncode != 0:
                    raise ValueError(f"cannot verify accepted commit for {row['id']}")
        candidates.append(row)
    return candidates


def next_action(directory, rows, last_merge, p1_candidates=False, waiting_p1=()):
    for action, matches in (
        ("OWNER_STOP_DEFECT", lambda row: row["defect_class"] == "DEFECT_DATA_LOSS" and row["status"] != "Принято"),
        ("CANDIDATE_PIPELINE", lambda row: row["status"] == "Кандидат"
         and (not p1_candidates or row["prev_status"] == "REGRESSION_DEFECT")),
        ("FIX_REGRESSION_DEFECT", lambda row: row["prev_status"] == "REGRESSION_DEFECT"
         and row["status"] == "Подтверждённый пробел"),
    ):
        if row := next((row for row in rows if matches(row)), None):
            return {"action": action, "row_id": row["id"]}
    candidates = regression_candidates(directory, rows, last_merge)
    pending_count = sum(row["regression_sha"] == "-" for row in candidates)
    if pending_count < 5 and p1_candidates:
        choices = [
            {"row_id": row["id"], "area": row["area"], "action": action}
            for status, action in (
                ("Кандидат", "CANDIDATE_PIPELINE"),
                ("Подтверждённый пробел", "IMPLEMENT_GAP"),
                ("В очереди", "RESEARCH_QUEUED_P1"),
            )
            for row in rows
            if row["priority"] == "1" and row["status"] == status and row["id"] not in waiting_p1
        ]
        if choices:
            return {"action": "P1_CANDIDATES", "rows": choices}
    elif pending_count < 5:
        for priority in ("1", "2"):
            eligible = [row for row in rows if row["priority"] == priority]
            if row := next((row for row in eligible if row["status"] == "Подтверждённый пробел"), None):
                return {"action": "IMPLEMENT_GAP", "row_id": row["id"]}
            if row := next((row for row in eligible if row["status"] == "В очереди"), None):
                return {"action": f"RESEARCH_QUEUED_P{priority}", "area": row["area"]}
    if pending_count:
        # A new regression round checks every unreleased acceptance on its fixed SHA.
        return {"action": "OPEN_LINEAR_REGRESSION", "rows": [row["id"] for row in candidates]}
    return {"action": "IDLE"}


def frozen_action_ids(directory):
    if not directory.is_dir():
        raise ValueError(f"{directory}: каталог фазы 5 не найден")
    action_files = sorted(directory.glob("components/*/actions.md"))
    if not action_files:
        raise ValueError(f"{directory}: нет файлов components/*/actions.md")
    result = set()
    for path in action_files:
        rel = path.relative_to(directory).as_posix()
        content = path.read_text(encoding="utf-8", errors="replace")
        result.update(row[0] for row in table({rel: content}, rel, ACTION))
    return result


def components_summary(directory):
    if not directory.is_dir():
        raise ValueError(f"{directory}: каталог карты не найден")
    components = {}
    unique_ids = set()
    for path in sorted(directory.glob("components/*/actions.md")):
        if not path.is_file():
            continue
        folder = path.parent.name
        rel = path.relative_to(directory).as_posix()
        rows = table({rel: path.read_text(encoding="utf-8", errors="replace")}, rel, ACTION)
        tech_path = path.parent / "technical.md"
        has_dom_passport = False
        if tech_path.is_file():
            tech_rel = tech_path.relative_to(directory).as_posix()
            try:
                has_dom_passport = validate_dom_passport(
                    {tech_rel: tech_path.read_text(encoding="utf-8", errors="replace")},
                    tech_rel,
                )
            except ValueError:
                has_dom_passport = False
        tested = sum(row[6] == "Подтверждено" for row in rows)
        code_only_rows = [row for row in rows if row[6] == "Реализовано по коду"]
        unique_ids.update(row[0] for row in rows if row[10] == "—" and row[5] != "Покрывается другим способом")
        components[folder] = {
            "rows": len(rows),
            "target_required": sum(row[5] == "Требуется" for row in rows),
            "target_uncovered": sum(
                row[5] == "Требуется" and row[6] in ("Частично", "Подтверждённый пробел", "Не установлено")
                for row in rows
            ),
            "needs_decision": sum(row[5] == "Требует решения" for row in rows),
            "tested": tested,
            "code_only": len(code_only_rows),
            "implemented": tested + len(code_only_rows),
            "partial": sum(row[6] == "Частично" for row in rows),
            "gap": sum(row[6] == "Подтверждённый пробел" for row in rows),
            "unknown": sum(row[6] == "Не установлено" for row in rows),
            "has_dom_passport": has_dom_passport,
            "code_only_ids": [{"id": row[0], "result": row[3], "evidence": row[7]} for row in code_only_rows],
        }
    sum_fields = ("rows", "target_required", "target_uncovered", "needs_decision", "tested", "code_only",
                  "implemented", "partial", "gap", "unknown")
    return {
        "components": components,
        "totals": {
            "components": len(components),
            "unique_actions": len(unique_ids),
            "with_dom_passport": sum(item["has_dom_passport"] for item in components.values()),
            **{field: sum(item[field] for item in components.values()) for field in sum_fields},
        },
    }


def main():
    cli = argparse.ArgumentParser(description="Работа с картой возможностей Loginom Studio")
    commands = cli.add_subparsers(dest="command", required=True)
    migration = commands.add_parser("migrate")
    migration.add_argument("source", type=Path)
    migration.add_argument("directory", type=Path)
    validation = commands.add_parser("lint")
    validation.add_argument("directory", type=Path)
    validation.add_argument("--staged", action="store_true", help="проверить содержимое индекса Git")
    validation.add_argument("--frozen", type=Path,
                            help="каталог замороженной карты до ревью (проверить сохранность ID и запретить новые локальные дубли)")
    validation.add_argument("--require-dom-passport", action="append", default=[], metavar="COMPONENT",
                            help="требовать раздел «Паспорт DOM / ExtJS» в technical.md для указанного компонента (или all)")
    summary = commands.add_parser("summary")
    summary.add_argument("directory", type=Path)
    summary.add_argument("--components", action="store_true", help="сводка покрытия по компонентам")
    selection = commands.add_parser("next")
    selection.add_argument("directory", type=Path)
    selection.add_argument("--last-loginom-merge-sha")
    selection.add_argument("--p1-candidates", action="store_true", help="показать упорядоченные строки P1 для координатора")
    selection.add_argument("--waiting-p1", action="append", default=[], metavar="ID",
                           help="исключить ожидающую решения владельца обычную строку в режиме --p1-candidates")
    args = cli.parse_args()
    try:
        if args.command == "migrate":
            migrate(args.source, args.directory)
        elif args.command == "lint":
            directory = Path(os.path.abspath(args.directory))
            root = map_repository(directory)
            if root:
                # Hook может задать временный индекс для частичного коммита.
                for name in git("-C", root, "rev-parse", "--local-env-vars").stdout.decode("ascii").splitlines():
                    if name != "GIT_INDEX_FILE":
                        os.environ.pop(name, None)
            prefix = directory.relative_to(root) if root else None
            lint(staged_files(root, prefix) if args.staged else {
                file.relative_to(args.directory).as_posix(): file.read_text(encoding="utf-8", errors="replace")
                for file in args.directory.rglob("*") if file.is_file()
            }, preserved_ids(root, prefix), frozen_action_ids(args.frozen) if args.frozen else None,
                 args.require_dom_passport)
        elif args.command == "summary" and args.components:
            print(json.dumps(components_summary(args.directory), ensure_ascii=False, separators=(",", ":"), sort_keys=True))
        else:
            rows = index_rows((args.directory / "index.tsv").read_text(encoding="utf-8"))
            result = ({field: Counter(row[field] for row in rows) for field in ("status", "priority")}
                      if args.command == "summary" else next_action(args.directory, rows, args.last_loginom_merge_sha,
                                                                    args.p1_candidates, args.waiting_p1))
            print(json.dumps(result, ensure_ascii=False, separators=(",", ":"), sort_keys=True))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
