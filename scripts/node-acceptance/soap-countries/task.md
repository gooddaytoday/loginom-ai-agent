Вызови операцию ListCountries сервиса Countries из WSDL https://api.testingapis.com/api/soap/countries?wsdl через SOAP 1.1. Порт и binding называются CountriesSoap. Используй подключение «Страны WSDL» без учётных данных. Входной таблицы нет.

В ответе выбери два поля Code и Name из повторяемого элемента Country. Для порта исключений выбери faultcode и faultstring. Выполни запрос, проверь все три порта и сообщи число строк и состояние запроса. Экспортируй набор данных с первого порта в countries.csv рядом с пакетом. Сохрани пакет в {{PACKAGE_PATH}}.
