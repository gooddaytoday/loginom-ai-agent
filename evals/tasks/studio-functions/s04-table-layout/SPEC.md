# S04 · Таблица результатов, сортировка, детализация и экспорт XLSX

Проверяет визуализатор «Таблица» без сохранения пакета (`Save=0`):

1. Открытие `/qa_designer/packages/viz_table.lgp` и запуск узла «Большая выборка» на `/qa_designer/inputs/sales_sample.csv`.
2. Сортировка по убыванию `Amount` и показ первых 10 строк.
3. Открытие и чтение панели детализации (`dock_visualizer_table_detail`).
4. Экспорт отсортированной таблицы в локальный `.xlsx`.

## Независимая проверка (`oracle.py`)

- Независимый расчёт по `fixtures/sales_sample.csv` (число строк, порядок убывания `Amount`, топ-10 значений, общая сумма).
- Чтение архивного `.xlsx` (`openpyxl` либо stdlib OOXML fallback) и точное сравнение.
- Отсутствие вызовов вымышленного `dock_action_inspect`.
- Отсутствие `LOGINOM_CALL_UNCERTAIN` / IPC-таймаутов.
- `save_count == 0`, SHA-256 `viz_table.lgp` и `sales_sample.csv` неизменны, БД заархивирована, секретов нет.
