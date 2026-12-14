# Предложение из авторского плана

## Факты и авторство

После propose/prepare следуй выданным argv. Для Structure/Modules сначала planning-index, затем нужные страницы node-facts и detail по `/dossier/semantic_facts`; для Editorial нужны свежие individual facts всех ordinary узлов. Продолжай next_offset. Восстанавливай только отмеченные пропущенные поля по точным detail pointers: не запускай отдельный CLI-процесс для каждого соседнего элемента уже доступной страницы. Unknown API остаётся unknown; external/unresolved компоненты сохраняют ограничения hard keep.

Заполняй существующий authoring scaffold: сохраняй точные ссылки, меняй только авторские решения, selection, project и proposal. Не переписывай native plan/choices. Основания нужны индивидуальные и конкретные, но краткие: роль, настройка, связь или причина сохранения. Blanket keep, универсальные основания и механическое сокращение до заданной длины недопустимы. Важные авторские пояснения и вычисления сохраняются по действующим контрактам; число обновлённых note objects не доказывает дословного сохранения текста.

## Необязательное поле proposal

Legacy authoring без proposal поддерживается. Для общего плана с явным распределением модулей используй генерируемое представление, когда оно применимо. Это top-level поле authoring, не project и не native contract. Строгая форма:

```json
{
  "schema": "package-beautify-proposal-1",
  "module_intents": [{"id": "destination", "name": "Название модуля", "purpose": "Конкретная ответственность", "source_module": "SOURCE_MODULE", "members": [{"case": "CURRENT_CASE_ID"}]}],
  "editorial_intent": {"individual_name_audit": true, "renew_notes": true, "preserve_author_text": true, "markdown_enabled": true, "layout": {"mode": "adaptive", "viewport": {"width": 1400, "height": 800}}},
  "archive": {"decision": "none", "basis": "Конкретная причина сохранения всех ветвей"},
  "access_changes": {"supported_as_needed": true},
  "limitations": ["Конкретное ограничение и зависимая область"]
}
```

Это пример формы, не готовые решения и не defaults. Необъявленные поля остаются необъявленными; источник source_module указывай только явно, не угадывай. Обещанный Modules требует module_intents. Вместо NodeRef допустим `{ "group": { "step": "CURRENT_STRUCTURE_STEP", "module": "SOURCE_MODULE", "scope": "SOURCE_SCOPE", "id": "AUTHORED_GROUP_ID" } }`: только существующая группа selection текущего Structure, включая вложенные группы. Это не ссылка на ещё не созданный объект будущего этапа и не historical GroupRef resolver. Состав должен полностью и однократно покрыть ordinary объекты выбранной области; нельзя назначить одновременно предка и потомка либо одну исходную часть двум модулям. Library expansion не выполняется.

Archive planned требует объявленного Archive step, none — конкретного основания. Флаги описывают последствия, не дают новых прав. Обновление пояснений автоматически включает пакетный Markdown, затрагивая существующие пояснения и комментарии вне выбранных модулей. Поэтому явная пара renew_notes=true, markdown_enabled=false отвергается. Отсутствующий Markdown-флаг не становится false; известное пакетное последствие всё равно раскрывается.

## Одно согласование

После успешной materialize prepare прочитай созданные proposal.md и proposal-projection.json по actual proposal_presentation. Проекция связывает источник, snapshot, факты, authoring, native plan и effective contract с хешем Markdown. Числовые пределы — конечные цели; отдельный текущий бюджет не подменяет их. Ближайший compiled этап не доказывает будущие PENDING результаты. Не редактируй generated Markdown вручную: исправь authoring и выполни prepare в новом каталоге.

В чате дай короткий конкретный план тем же человеческим языком и ссылку на подробный Markdown, без повторения всего файла. Согласование одно на весь конечный план с существенными последствиями. Затем агент выбирает поддерживаемые операции, Archive/access и технические флаги внутри согласованного объёма без повторных вопросов; все native guards, proofs и ограничения сохраняются. Legacy путь требует столь же конкретного плана вручную. Итог остаётся парой нового пакета и Markdown-отчёта изменений.

## Читать фактические результаты

После выполнения сначала читай существующий execution_summary: dependency_access_adjustments, package_setting_changes, module_map и renamed_modules. module_map может быть частичной картой alias → actual Unit ID; её размер не равен числу модулей пакета, а renamed_modules содержит ID, не названия. При неизвестном пересечении категорий доступа общий итог unknown; отдельные категории нельзя суммировать вслепую. Missing/malformed остаётся unknown, объявленный пустой список означает ноль. Длинные значения восстанавливаются по report pointers и SHA полного отчёта. Не начинай с grep backend-кода или полного stage JSON, если сводка уже содержит нужный факт.

check возвращает verified_stage_summaries с фактическим registered status и ссылкой на текущие байты run.json. Это отображение зарегистрированных результатов после integrity checks, не свежая независимая проверка native-семантики, не разрешение повторить этап и не повторное согласование. Pending/unsafe outcomes требуют существующего check_registered_state/recovery маршрута. Состояние cleaned описывает исторический этап после удаления принадлежащих run временных файлов.

finish возвращает идентичности опубликованной пары package_identity/report_identity (SHA-256, device, inode) и отдельные пути/ссылки. report_identity относится к человеческому Markdown; SHA compact technical JSON report — другая идентичность. Отсутствующие поля не восстанавливай предположениями.
