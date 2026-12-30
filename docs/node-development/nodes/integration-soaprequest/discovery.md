# SOAP-запрос · исследование этапа 0

9 декабря 2026 г., обычный пользователь, собственный черновик на
`app.loginom.ai/app/?testable=true`. `LoginForm;Login;lblProductVersion` —
7.4.2. База runtime — `v045-soap@8f02323f40b0b9e370a5e9d91b4a5f4f940337e9`.

## Подключение и серверная доступность

В «Модуль → Подключения → Веб-сервисы → SOAP-сервис» двойной клик по
`ConnectionsViewWizard;…>Веб-сервисы>SOAP-сервис;TreeText` добавляет плитку.
Через `btnConfigConnection` открывается `WizardModelConnectionForm`.
`ConnectionWizard;pedWSDLSource;ValueControl` принимает URL.
`btnSourceTest` выполняет серверный тест, `btnDone` сохраняет настройки
в пакете. Это доступно обычному пользователю без настроек администратора.
В сетевом тесте использованы проверка сертификата, таймаут подключения
60 000 мс, основной WSDL и аутентификация «Не требуется».

| WSDL | Результат native «Тестировать» и Execute |
|---|---|
| [Testing APIs Countries](https://api.testingapis.com/api/soap/countries?wsdl) | Тест успешен. `Countries → CountriesSoap → CountriesSoap → ListCountries` (SOAP 1.1, action `http://example.com/countries/ListCountries`) выполнился без входной таблицы и вернул 10 строк на порту 0, все с `RequestID=0`. Binding 1.2 виден в мастере; мастер остановил его настройку до Execute. |
| [Testing APIs Calculator](https://api.testingapis.com/api/soap/calculator?wsdl) | Тест успешен. Мастер показал отдельные bindings `CalculatorSoap` 1.1 и `CalculatorSoap12` 1.2. В SOAP 1.1 сервер вернул SOAP fault на `Add` без входных значений и на `Divide` с сопоставленными столбцами. Успешный числовой результат калькулятора не подтверждён. |
| [DataFlex CountryInfo](https://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso?WSDL) | Сообщение теста в `msgbox;cnt;cnt;MessagesView`: ошибка загрузки WSDL, `TCP/IP Socket error -2: Operation now in progress`. |

Для воспроизводимого публичного smoke подходит `Countries/ListCountries`.
У `GetCountryInfo` и калькулятора скалярные входы. Для проверки повторяемых
элементов и структурированного fault используется `Sum` из развёрнутого
тестового сервиса. Маршруты и входные данные описаны в [приёмке](acceptance/README.md).

## Компонент, мастер и порты

Палитра `ModelForm;colVendors_Компоненты>Интеграция>SOAP-запрос;TreeText`
доступна. DOM пиктограммы — `bg-vendor-icon-wsdlclient`, для ссылки
подключения — `bg-vendor-icon-wsdlclientconnection`. Fulltype
`component.integration.SoapRequest` зафиксирован в реестре узлов, в DOM
палитры видны локализованная метка и класс пиктограммы.

Подключение перетаскивается из «Подключения → Текущий модуль» как ссылка
`Graph;↶SOAP:…`; её `Output_Connection-0` связывается с обязательным
`Input_Connection-0` узла. Также видны `Input_Var-1` и
`Input_Data-2`. Вызов `ListCountries` выполнен с одной связью подключения,
переменный вход оставался свободным. Выходы `Output_Data-0/1/2`
соответствуют «Набор данных», «Исключения (WSDL fault)», «Дополнительные данные».

Наблюдавшиеся страницы под `MF;TF-1;WizrdMCF`:

| Страница | Элемент и наблюдение |
|---|---|
| Настройка входных столбцов | `TuneDataSourceInputPortWizard`. У свежего узла без таблицы пустой список. |
| Выбор метода запроса | `RequestMethodWizard;btnConnect` активирует связь. Радиокнопка `colChecker_…` выбирает операцию внутри service/port/binding. Успешный переход требует стабилизации дерева после «Подключить». |
| Настройка запроса | `WSDLRequestWizard;colRequestLink_…` показывает сопоставленный технический столбец. `btnAutoLink` открывает подтверждение. Для Divide после него прочитаны связи `intA → intA`, `intB → intB`. У ListCountries список аргументов пустой. |
| Настройка ответа сервиса | `OperationOutputWizard;colTreeNode_…;TreeCheckbox` выбирает лист. Для Countries выбраны `Code`, `Name` внутри повторяемого `Country`. |
| Настройка обрабатываемых исключений | `OperationFaultsWizard;colTreeNode_0>Fault>…;TreeCheckbox`. В SOAP 1.1 доступны `faultcode`, `faultstring`, `faultactor` и detail. |
| Настройка пользовательских заголовков | `WSDLCustomHeadersWizard`. Проходили с пустым списком. |
| Дополнительные параметры | `AdditionalParamsWizard;rbSimple` по умолчанию выбран. `rbComplex;DisplayEl` включает выбор ID в `cbxField;boundlist`. Из остальных настроек видны timezone ответа, составные имена и метки, дублирование, XSD, описание ошибок, raw, timeout и отладка. |
| Описание узла | `DoneWizard`, `btnDone` сохраняет настройки, `btnExecute` выполняет. |

На шаге выбора метода до выбора операции `WizrdMCF;btnError` показывает
причину «Не выбрана операция WSDL для осуществления запроса» в
`msgbox;cnt;cnt;MessagesView`. При отсутствующей связи кнопка
`RequestMethodWizard;btnConnect` с текстом «Не подключено» недоступна.
Номера в сгенерированных `data-tid` повторно открытого мастера меняются:
например, `Calculator` стал `Calculator-0`, `Сообщение:_input` —
`Сообщение:_input-0`. Идентичность операции нужно подтверждать по
текущему дереву и всей цепочке service/port/binding/operation.

При изменении binding сохранённого `ListCountries` с 1.1 на 1.2 на шаге
«Настройка запроса» переход отклонён. `btnError` показывает «Значение индекса
0 параметра "Items" вне диапазона [0, -1]». На свежем узле с выбранным
`CountriesSoap12` ответное дерево содержит только сообщение и часть
`parameters`. Переход на странице исключений остановлен с причиной из
`btnError` — `Cannot read properties of null (reading 'FindRootNode')`.

## Таблицы и жизненный цикл

Порт читается через контекстное меню `mn;mniShowDataPreview` и
`ModelForm;PreviewWindow`. На выходе Countries поля в порядке
`RequestID`, `Code`, `Name`; строковые значения наблюдались для
`Code` и `Name` под составными метками. Порядок кодов в этом ответе
`US, GB, IN, DE, FR, JP, BR, CA, AU, ZA`. На выходе 2 одна строка
`RequestID=0, ErrorCode=0, ErrorDesc=Нет ошибок`.

Для Calculator/Divide с тремя входными строками выход 0 содержал схему
`RequestID, DivideResult` и ноль строк.
Выход 1 — `RequestID, FaultName, faultcode, faultstring`. Для ID 0, 1, 2
получены `soap:Client` и `Element 'intA' is missing or is not a valid integer.`,
ячейки `FaultName` визуально пусты. Выход 2 — `RequestID, ErrorCode,
ErrorDesc` в этом порядке. Для всех трёх строк `ErrorCode=5`,
`ErrorDesc=Сервер вернул сообщение об ошибке`. Активация узла завершилась
с доступными портами. Причина ошибки со стороны сервиса известна из fault;
фактическая сериализация `intA` требует отдельного наблюдения.

Группировка на том же Divide по `intB` со входом `3, 0, 3` дала три
диагностические строки с этими ID. После перестановки строк на `3, 3, 0`
повторное выполнение сохранённой настройки дало две диагностические строки
с ID `3, 0`. Loginom объединял смежные одинаковые ID. На портах
0/1/2 вместо `RequestID` в хвосте схемы появилось исходное поле `intB`.
Порядок полей: `DivideResult, intB`, `FaultName, faultcode, faultstring, intB`
и `ErrorCode, ErrorDesc, intB` соответственно. Оба групповых вызова вернули
fault. Калькулятор подтвердил группировку на уровне нативной диагностики.
Передача разных значений повторяемого элемента подтверждена отдельно на `Sum`.

`btnExecute` мастера и `mn;mniActivateNode` вызывают операцию. Отдельный
Teach перед Execute для этих сценариев не потребовался. Команда
`mn;mniTeachNode` присутствует в общем меню. Повторный Execute применил
сохранённую группировку к изменившимся входным данным. После снятия
активации предпросмотр показывает «Узел не активирован».

## Нативная проба на тестовом сервисе

9 декабря 2026 г., Loginom 7.4.2, база этапа 1
`0d244867795ac99e0b953b5c530cf416923baa51` (`v045-soap`, CLI 0.4.5).
Loginom загрузил WSDL по HTTPS с проверкой сертификата и выполнил `Sum` и
`Dates` через SOAP 1.1. Схемы приведены в наблюдавшемся порядке столбцов.

| Операция и режим | Порт | Столбцы и типы |
|---|---:|---|
| `Sum` по строкам | 0 | `RequestID` integer, `Total` integer, `RequestId_1` string |
| `Sum` по строкам | 1 | `RequestID` integer, `FaultName` string, `Code` string |
| `Sum` по строкам | 2 | `RequestID` integer, `ErrorCode` integer, `ErrorDesc` string |
| `Sum` по группам | 0 | `Total` integer, `OrderId` string, `RequestId` string |
| `Sum` по группам | 1 | `FaultName` string, `Code` string, `OrderId` string |
| `Sum` по группам | 2 | `ErrorCode` integer, `ErrorDesc` string, `OrderId` string |
| `Dates` по строкам | 0 | `RequestID` integer, `RequestId_1` string |

По строкам `Sum` отправил пять POST, по группам три. Для `ORD-A` все три
`Item` (`10`, `20`, `11`) вошли в один запрос и дали `Total=41`. Отрицательное
значение дало `Code=NEGATIVE_ITEM` на порту 1 и `ErrorCode=5` на порту 2.
Журнал подтвердил `X-Case-Id` и сериализацию `Date` и `DateTime` для трёх
политик временной зоны запроса. Подробности сверок есть в [приёмке](acceptance/README.md).

Без входной таблицы Loginom отправил один `<Sum/>` без обязательного
`RequestId`. Сервис вернул HTTP 400, на порту 2 появились `RequestID=0`
и `ErrorCode=6`. Успешный вызов без входа и различие NULL и пустой строки
в ответе имеют статус `not_checked`.

### Повторная сверка порядка группового Sum

9 декабря 2026 г., LAB-4315, Loginom 7.4.2 с `?testable=true`.
В своей паре нативно выполнены два варианта. В первом заново исполнен узел,
который обработчик `soap-stage-one@166357a3f5` сразу настроил на группы.
Во втором повторена последовательность пробы LAB-4318. Сначала выполнен
тот же запрос по строкам с заголовком `X-Case-Id: lab4318-rows`,
затем тот же узел переведён на группы по `OrderId`.
В групповых вариантах `OrderId` передавался в `RequestId`, а `Item`
в повторяющийся `Item`. Выбраны `Total`, `RequestId` и `SumFault.Code`,
описания кодов завершения включены. В обоих вариантах ledger подтвердил
три POST с массивами `[10,20,11]`, `[5]`, `[-1]` и статусами 200/200/500.

| Порт | Сразу настроен на группы | После выполнения по строкам |
|---|---|---|
| 0 | `OrderId, Total, RequestId` | `Total, OrderId, RequestId` |
| 1 | `OrderId, FaultName, Code` | `FaultName, Code, OrderId` |
| 2 | `OrderId, ErrorCode, ErrorDesc` | `ErrorCode, ErrorDesc, OrderId` |

Технические имена сняты из `PreviewWindow;PreviewForm;DataSetForm;normalHeaderCt`.
Дополнительное исполнение первого узла с тем же `X-Case-Id: lab4318-rows`
сохранило `OrderId` первым на всех портах. Ledger подтвердил заголовок
и массивы в трёх запросах. При одинаковых групповых настройках порядок
различался после перехода из режима по строкам. `soap-sum-groups`
создаёт узел сразу с группировкой, поэтому `acceptance/oracle.py`
фиксирует первый наблюдавшийся порядок.

Источники контракта мастеров и операций. [Подключение SOAP-сервиса](https://help.loginom.ru/userguide/integration/connections/list/soap-service.html),
[SOAP-запрос](https://help.loginom.ru/userguide/processors/integration/soap-request.html),
[операции Testing APIs](https://testingapis.com/guides/free-soap-api-for-testing/).
