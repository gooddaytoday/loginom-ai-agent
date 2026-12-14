# Локальная сборка в Loginom AI Agent

Работай с файлами в пределах разрешений среды. Разрешай пути к scripts от абсолютного каталога установленного скилла. Перед первым вызовом сборщика проверь выбранный Python 3.9–3.15 и lxml. Если интерпретатор недоступен, сообщи MISSING_PYTHON. Иначе выполни блок через выбранный интерпретатор с -B -X utf8 -c или через stdin.

<!-- runtime-preflight:start -->
```python
import sys
if not (3, 9) <= sys.version_info[:2] <= (3, 15):
    print('UNSUPPORTED_PYTHON: required Python 3.9-3.15', file=sys.stderr)
    raise SystemExit(2)
try:
    from lxml import etree
except (ImportError, OSError) as error:
    print('MISSING_LXML: lxml.etree unavailable for selected Python: ' + str(error), file=sys.stderr)
    raise SystemExit(3)
print('RUNTIME_READY: Python and lxml.etree available')
```
<!-- runtime-preflight:end -->

Переходи к операциям сборщика после RUNTIME_READY. При UNSUPPORTED_PYTHON или MISSING_LXML укажи причину. Подготовка интерпретатора и зависимостей выполняется отдельно.

Для сохранения проектного решения и создания пакета с инструкцией требуются локальные файловые операции. Перед сборкой дождись согласия с актуальным решением. После проверки выдай пользователю все три фактически созданных файла.
