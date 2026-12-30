# Записи, статистика и фильтры куба

Открой `/qa_designer/packages/cube_detail.lgp`. Выполни только импортёр «Продажи» в памяти через `dock_scenario_execution` с `mode: "activate_node"`. Импортёр читает `/qa_designer/inputs/cube_demo.csv`. На активном выходе открой или создай куб в памяти через `dock_visualizer_chart_cube` с `kind: "cube"`, `dimension: "Region"` и `fact: "Value"`. Эта операция ставит Region в строки и включает сумму Value. Ту же настройку можно выполнить через `dock_visualizer_cube_layout` с Region в строках и `dock_visualizer_cube_measures` с суммой Value.

На той же карточке прочитай табличную детализацию ячейки North по факту Value через `dock_visualizer_cube_detail_records`. Укажи `cell_path` с `row_path: ["North"]`, `col_path: []` и `fact: "Value"`. Затем передай `cell: {row_index, col_index}` из ответа детализации в `dock_visualizer_cube_detail_stats`. Если нужен `cell_path` для статистики, возьми точные `agg` и `display` из `fact.aggregation` и `fact.type` заголовка матрицы. Отдельно прочитай отметки фильтра Region. Не меняй фильтры, узлы и связи. Не сохраняй пакет и не используй «Сохранить как».

Пакет и CSV взяты из s10 (Wave 3, `1d930b78e7`). Оракул сверяет записи с CSV и связывает три чтения с настроенной карточкой и её выходом. Проверка требует `Save=0`, `Save As=0` и неизменный SHA-256 исходных файлов.
