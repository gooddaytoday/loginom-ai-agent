import {NODE_TYPES} from './node-contracts.mjs';

// The kinds of nodes in Loginom 7.4.2 that Dock does not build, and the words of earlier and translated captions.
const others=['1С Запрос','ARIMAX','Deductor Warehouse','EM Кластеризация','Kafka','XML файл','REST-сервис','SOAP-сервис','Калькулятор (дерево)',
 'Кластеризация транзакций','Нейросеть (классификация)','Нейросеть (регрессия)','Самоорганизующаяся сеть','Разбор XML','Формирование XML',
 'Набор XSD-схем','Выполнение программы','Выполнение узла','Узел-ссылка',
 'Узел','Компонент','Фильтр','node','component','filter','grouping','calculator','sorting','join','union','submodel'];
const plain=caption=>caption.trim().toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ');
// «Переменные сценария» is in every scenario and cannot be renamed.
const standard=new Set([...Object.values(NODE_TYPES).filter(({type})=>type!=='variables.user').map(({title})=>title),...others].map(plain));

/** Whether a caption only names the kind of the node, with or without a number, so it says nothing about the result. */
export const isStandardCaption=caption=>!caption.trim()
 ||standard.has(plain(caption).replace(/[ _-]*\d+$/,'').replace(/ \((?:импорт|экспорт)\)$/,''))||standard.has(plain(caption));
