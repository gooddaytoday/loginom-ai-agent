import {posix, win32} from 'node:path';

const driverPassword = 'qz7left:middle@fixture qz7right';
export const nativeDriverAddressCases = [
  ['SQL Server TCP address', `Server=tcp:fixture.example.test,1433;Database=fixture;PWD=${driverPassword};UID=reader`,
    'Server=tcp:fixture.example.test,1433;Database=fixture;[redacted];UID=reader'],
  ['Npgsql host list', `Host=first.example.test:5432,second.example.test:6432;Password=${driverPassword};Username=reader`,
    'Host=first.example.test:5432,second.example.test:6432;Password= [redacted];Username=reader'],
  ['IPv6 address', `Host=[2001:db8::17]:5432;Password=${driverPassword};Username=reader`,
    'Host=[2001:db8::17]:5432;Password= [redacted];Username=reader'],
  ['URL in an address field', `Server=postgres://qz7user:qz7urlsecret@fixture.example.test;Password=${driverPassword};UID=reader`,
    'Server=postgres://fixture.example.test ;UID=reader', undefined, ['postgres://','fixture.example.test']],
  ['quoted URL with a semicolon in an address field', 'Server="postgres://qz7user:qz7left;param=qz7right@fixture.example.test";UID=reader',
    'Server="postgres://fixture.example.test', undefined, ['postgres://','fixture.example.test']],
  ['quoted URL before separate connection metadata', 'Server="postgres://qz7user:qz7left;param=qz7right@fixture.example.test"; UID=reader',
    'Server="postgres://fixture.example.test"; UID=reader', undefined, ['postgres://','fixture.example.test']],
  ['credential field inside a quoted address', 'Data Source="Authorization=qz7left";UID=reader',
    'Data Source="Authorization= [redacted]";UID=reader'],
];

export const nativeRedactionRegressionCases = [
  ['PWD diagnostic with userinfo-shaped password', 'PWD:qz7fixtureleft:middle@fixture.test qz7fixtureright;Database=sales',
    '[redacted];Database=sales', ['qz7fixtureleft', 'qz7fixtureright']],
  ['Windows Data Source path spanning a semicolon',
    `Не удалось открыть файл Data Source=${win32.join('C:\\','Users','qz7fixtureleft;qz7fixtureright','database.accdb')}`,
    'Не удалось открыть файл Data Source=[путь скрыт]',
    ['qz7fixtureleft', 'qz7fixtureright', 'database.accdb']],
];

export const nativeJsonKeyRegressionNames = ['clientKey','sshKey','storageKey','licenseKey'];

const boundaryValue = 'qz7boundary';
export const nativeFieldBoundaryCases = [
  ['non-ASCII JSON key prefix', JSON.stringify({'clé-clientKey':boundaryValue,status:403}), [boundaryValue]],
  ['long command-line option', '--password='+boundaryValue, [boundaryValue]],
  ['CRLF before the separator', 'ClientKey\r\n: '+boundaryValue, [boundaryValue]],
];

export const nativeProtectedTailCases = [
  ['base mask covers an unrecognized driver property', 'Server=https://fixture.test;auth:'+boundaryValue+';UID=reader', [boundaryValue], undefined, ['https://fixture.test']],
  ['base mask covers a compact JSON tail', JSON.stringify({clientKey:boundaryValue,auth:boundaryValue,status:403}), [boundaryValue]],
  ['base mask covers a tail beyond quoted Oracle userinfo',
    'CONNECT reader/"fixture /private/path@ other"@//fixture:1521/db auth:'+boundaryValue, [boundaryValue]],
];

export const nativeJsonAuthLastCase = ['ordinary PrimaryKey and neighboring auth in compact JSON',
  JSON.stringify({PrimaryKey:'ID',auth:'qz7intervalauth'}), ['qz7intervalauth'], '"PrimaryKey":"ID"'];
export const nativeJsonAuthFirstCase = ['auth before ordinary PrimaryKey in compact JSON',
  JSON.stringify({auth:'qz7intervalauth',PrimaryKey:'ID'}), ['qz7intervalauth'], '"PrimaryKey":"ID"'];

export const nativeIntervalRegressionCases = [
  ...['Data Source','Server'].map(key => [
    'URL token with a semicolon in '+key,
    key+'=https://fixture.test/?token=qz7intervalstart;uid=qz7intervaltail',
    ['qz7intervalstart','qz7intervaltail'], undefined, ['https://fixture.test'],
  ]),
  nativeJsonAuthLastCase,
];

// Exact expectations from earlier review rounds; each row names the round
// whose leak or over-masking it reproduces.
export const nativeErrorRedactionCases = [
  ['LAB-2427 doubled double quotes', 'Password="fixture double"";masked double tail";UID=reader', 'Password= [redacted];UID=reader'],
  ['LAB-2427 doubled single quotes', "PWD='fixture single'';masked single tail';UID=reader", '[redacted];UID=reader'],
  ['LAB-2443 double quote after backslash', String.raw`Password="fixture double\"";masked backslash tail";UID=reader`, 'Password= [redacted];UID=reader'],
  ['LAB-2443 single quote after backslash', String.raw`PWD='fixture single\'';masked backslash tail';UID=reader`, '[redacted];UID=reader'],
  ['LAB-2443 double-quoted multiline', 'Password="fixture double;\nmasked newline tail";UID=reader', 'Password= [redacted];UID=reader'],
  ['LAB-2443 single-quoted multiline', "PWD='fixture single;\r\nmasked newline tail';UID=reader", '[redacted];UID=reader'],
  ['LAB-2443 literal trailing backslash', String.raw`Password="fixture trailing\";UID=reader`, 'Password= [redacted];UID=reader'],
  ['LAB-2483 escaped quote before semicolon', String.raw`Password="fixture legacy\";masked legacy tail";UID=reader`, 'Password= [redacted];UID=reader'],
  ['LAB-2483 apostrophe in quoted Windows profile',
    `Error opening '${win32.join('C:\\','Users',"Fixture's Profile",'masked-tail.txt')}'`,
    "Error opening '[путь скрыт]\\masked-tail.txt'"],
  ['LAB-2483 apostrophe in quoted Unix profile',
    `Error opening '${posix.join('/','home',"Fixture's Profile",'masked-tail.txt')}'`,
    "Error opening '[путь скрыт]/masked-tail.txt'"],
  ['LAB-2483 semicolon in unquoted Windows profile',
    `Error opening ${win32.join('C:\\','Users','Fixture;Profile','masked-tail.txt')}\nNext diagnostic`,
    'Error opening [путь скрыт]\nNext diagnostic'],
  ['LAB-2492 apostrophe in a token of a double-quoted URL',
    `Запрос "https://example.test/api?token=fixture'masked-tail&page=2" отклонён`, 'Запрос "https://example.test" отклонён'],
  ['LAB-2492 Windows profile in typographic single quotes',
    `Нет доступа к ‘${win32.join('C:\\','Users','Fixture Profile','masked-tail.txt')}’ в узле «Импорт CSV»`,
    'Нет доступа к ‘[путь скрыт]\\masked-tail.txt’ в узле «Импорт CSV»'],
  ['LAB-2492 text between two paths in the same quotes',
    `Копирование "${win32.join('C:\\','Users','Fixture','input.csv')}" в "${win32.join('D:\\','Data','output.csv')}" не выполнено`,
    'Копирование "[путь скрыт]\\input.csv" в "[путь скрыт]\\output.csv" не выполнено'],
  ['caption after a quoted path', `Файл "${win32.join('C:\\','Users','Fixture','input.csv')}" не найден (узел "Импорт")`,
    'Файл "[путь скрыт]\\input.csv" не найден (узел "Импорт")'],
  ['ambiguous apostrophe before punctuation inside a quoted path',
    `'${win32.join('C:\\','Users',"Teachers' Notes",'report (1)')}'.`, "'[путь скрыт]\\report (1)'."],
  ['URL next to diagnostic punctuation', 'Request ...https://example.test/x refused', 'Request ...https://example.test refused'],
  ['driver quoted password after a port', 'Server=fixture.example.test:5432;Password="qz7left:middle@fixture qz7right";UID=reader',
    'Server=fixture.example.test:5432;Password= [redacted];UID=reader'],
  ['driver braced password after a port', 'Server=fixture.example.test:5432;PWD={qz7left:middle@fixture qz7right};UID=reader',
    'Server=fixture.example.test:5432;[redacted];UID=reader'],
  ['driver unquoted password after a port', 'Data Source=fixture.example.test:5432;Password=qz7left:middle@fixture qz7right;UID=reader',
    'Data Source=fixture.example.test:5432;Password= [redacted];UID=reader'],
  ...nativeDriverAddressCases,
  ...nativeRedactionRegressionCases,
];

// Both outputs know this value, as they know the connection password.
export const nativeErrorKnownValue = 'qz7known';

// Ordinary diagnostics the model needs must pass unchanged.
export const nativeErrorPlainTexts = [
  'Узел «Импорт CSV»: файл input.csv не найден',
  'Файл "отчёт 2024.xlsx" занят другим процессом',
  'Ошибка 10 / 2 в узле «Калькулятор»: деление на ноль',
  'Дата 01/02/2024 и отношение 3/4 вне диапазона',
  'Протокол TCP/IP недоступен и/или порт занят',
  'Относительные пути data\\input.csv и ./data/x.csv не изменились',
  "Can't open 'input.csv': file isn't readable",
  'UID=reader; Server=db.example.test:5432; Database=sales',
  'Неверный пароль или имя пользователя',
  'Срок действия token истёк',
  'Duplicate key=5 in column "Код"',
  "PrimaryKey: ID; ForeignKey: CustomerID; Unexpected token: ')'",
  '{"PrimaryKey":"ID","ForeignKey":"CustomerID"}',
  'Поля compass, session_id и code отсутствуют',
  'Напишите на reader@example.test или проверьте data/input.csv',
  'Файл data/import@2.csv не найден',
  'Файл data/import@2.csv: отказ',
  'Файлы data/import@2.csv не найдены',
  'Отказано в доступе к файлам «data/import@batch.xlsx»',
  'Cannot open file "data/import@batch.xlsx"',
  'не удалось открыть „data/import@batch.xlsx“',
  'Узел "Калькулятор 1" (группа «Подготовка/Очистка») завершился с ошибкой',
  'Значение ‘A/B’ не найдено в справочнике “Регионы”',
  'Строка 5: ожидалось ";" после значения',
];

// Class matrix. In every variant each `secrets` fragment must disappear and
// each `keep` fragment must survive.
const kinds = [['double', '"', '"'], ['single', "'", "'"], ['typographic single', '‘', '’'],
  ['typographic double', '“', '”'], ['guillemets', '«', '»'], ['unquoted', '', '']];
const characters = kind => [['apostrophe', "'"], ['double quote', '"'], ['typographic apostrophe', '’'],
  ['closing guillemet', '»'], ['space', ' '], ['semicolon', ';'], ['ampersand', '&'],
  ['apostrophe and space', "' "], ['space and apostrophe', " '"], ['double quote and space', '" '],
  ...kind[1] ? [['own closer and space', kind[2] + ' '], ['space and own opener', ' ' + kind[1]]] : []];
const next = '\nСледующая строка';
const positions = [
  ['start', (value, kind) => ({message: `${kind[1]}${value}${kind[2]} — ошибка узла «Импорт CSV»`,
    before: [], after: ['ошибка узла', 'Импорт CSV']})],
  ['middle', (value, kind) => ({message: `Узел «Импорт CSV»: ошибка ${kind[1]}${value}${kind[2]} при чтении данных`,
    before: ['Узел «Импорт CSV»: ошибка'], after: ['при чтении данных']})],
  ['end', (value, kind) => ({message: `Узел «Импорт CSV»: ошибка ${kind[1]}${value}${kind[2]}`,
    before: ['Узел «Импорт CSV»: ошибка'], after: []})],
  ['punctuation', (value, kind) => ({message: `Узел «Импорт CSV»: ошибка (${kind[1]}${value}${kind[2]}), повторите запуск.`,
    before: ['Узел «Импорт CSV»: ошибка ('], after: ['повторите запуск.']})],
  ['same quotes', (value, kind) => {
    const [open, close] = kind[1] ? [kind[1], kind[2]] : ['«', '»'];
    return {message: `Узел ${open}Импорт CSV${close} не прочитал ${kind[1]}${value}${kind[2]}; узел ${open}Экспорт XLSX${close} ждёт`,
      before: [`Узел ${open}Импорт CSV${close} не прочитал`], after: [`узел ${open}Экспорт XLSX${close} ждёт`]};
  }],
];

const variants = (name, shapes, {allowed = () => true, visible = () => [], keepsAfter = () => true}) =>
  shapes.flatMap(([shapeName, shape, secrets]) => kinds.flatMap(kind => characters(kind)
    .filter(([, character]) => allowed(kind, character))
    .flatMap(([characterName, character]) => positions.map(([positionName, position]) => {
      const placed = position(shape(character), kind);
      return {label: `${name}: ${shapeName}, ${kind[0]}, ${characterName}, ${positionName}`,
        message: placed.message + next, secrets,
        keep: [...placed.before, ...(keepsAfter(kind) ? placed.after : []), next.trim()], visible:visible(placed.message)};
    }))));

const sides = ['qz7left', 'qz7right'];
const privateKeyWithField = [
  '-----BEGIN ' + 'PRIVATE KEY-----', sides[0], 'pass="' + sides[1],
  '-----END ' + 'PRIVATE KEY-----', '" — отказ',
].join('\n');
const urlShapes = [
  ['query token', character => `https://qz7host.example.test/qz7path?mode=full&token=qz7left${character}qz7right&page=2`,
    ['qz7path', ...sides]],
  ['user info', character => `https://qz7user:qz7left${character}qz7right@qz7host.example.test/qz7path`,
    ['qz7user', 'qz7path', ...sides]],
  ['fragment token', character => `https://qz7host.example.test/callback#access_token=qz7left${character}qz7right&state=1`,
    sides],
  ['database URL', character => `postgres://qz7user:qz7left${character}qz7right@qz7host.example.test:5432/sales`,
    ['qz7user', ...sides]],
  ['JSON-escaped URL', character => `https:\\/\\/qz7host.example.test\\/qz7path?token=qz7left${character}qz7right`,
    ['qz7path', ...sides]],
];
const queryShapes = [
  ['relative query', character => `api/v1/data?token=qz7left${character}qz7right&page=2`, sides],
  ['bare fragment', character => `callback#access_token=qz7left${character}qz7right&state=1`, sides],
];
const profile = ['qz7left', 'qz7right'];
const pathShapes = [
  ['Windows drive', character => win32.join('C:\\', 'Users', `qz7left${character}qz7right`, 'AppData', 'qz7file.csv'), profile],
  ['mixed separators', character => ['C:', 'Users', `qz7left${character}qz7right`, 'Documents', 'qz7file.csv']
    .reduce((path, part, index) => path + (index % 2 ? '/' : '\\') + part), profile],
  ['UNC share', character => `\\\\qz7host\\Users\\qz7left${character}qz7right\\qz7file.csv`, ['qz7host', ...profile]],
  ['Windows root without drive', character => `\\Users\\qz7left${character}qz7right\\qz7file.csv`, profile],
  ['Unix home', character => posix.join('/', 'home', `qz7left${character}qz7right`, 'qz7file.csv'), profile],
  ['macOS home', character => posix.join('/', 'Users', `qz7left${character}qz7right`, 'Library', 'qz7file.csv'), profile],
  ['home shortcut', character => `~/qz7left${character}qz7right/qz7file.csv`, profile],
  ['file URI', character => 'file:///' + posix.join('C:', 'Users', `qz7left${character}qz7right`, 'qz7file.csv'), profile],
];
const hasSpace = (kind, character) => /\s/.test(character);

// Source positions of the leaf come from the fixture, independently of the sanitizer.
export function* pathWidthProbes() {
  const directories = ['branch','Jane.Doe','Архив.Запад'].flatMap(name=>[
    '', ' sales office', ' (Finance (West))', ' (Finance (West', ' )Finance(',
    ' [Archive [2026]]', ' [Archive', ' Archive]', ' [Архив (Запад)]',
  ].map(qualifier=>name+qualifier));
  const names = ['sales.csv','sales(2026).csv','сводка[год].csv','Jane.Doe'];
  for (const [root,separator] of [['C:\\data\\','\\'],['\\\\fixture\\share\\','\\'],['/srv/','/'],['file:///srv/','/']]) {
    const suffixes = root.startsWith('file:') ? ['', '?view=quarterly#internal-notes',
      '?token=fixture#internal-notes', '?target=/private/inside.csv#internal-notes', '#internal-notes'] : [''];
    for (const directory of directories) for (const name of names) for (const suffix of suffixes) {
      for (const quote of ['', '"', "'"]) for (const tail of ['', ' failed', ' access/denied.csv']) {
        const prefix = 'Open '+quote+root+directory+separator+'private'+separator;
        const message = prefix+name+suffix+quote+tail;
        yield {label:'qualified path '+message,message,secrets:[],
          visible:[[prefix.length,prefix.length+name.length]]};
      }
    }
  }
  const message = 'Server=postgres://fixture.test:5432;UID=reader';
  yield {label:'adjacent driver property',message,secrets:['UID=reader'],visible:['postgres://fixture.test:5432']};
}

export const nativeErrorRedactionClasses = {
  // The URL fixtures expose only their fixed scheme and authority.
  url: variants('URL', urlShapes, {allowed: (kind, character) => kind[1] || !hasSpace(kind, character),
    visible: message => [message.match(/(?:https|postgres):(?:\\?\/){2}/)[0], message.match(/qz7host\.example\.test(?::5432)?/)[0]]}),
  // A query parameter without a scheme ends at `&`, `#`, whitespace or the line end.
  query: variants('query', queryShapes, {allowed: (kind, character) => !/[\s&#]/.test(character)}),
  // The migration base protects the rest of the line after an unquoted path.
  path: variants('path', pathShapes, {visible: () => ['qz7file.csv'], keepsAfter: kind=>Boolean(kind[1])}),
  field: fieldVariants(),
  driver: driverVariants(),
  assignments: [
    ['secret key', `secret-key=${sides[0]} — отказ`],
    ['access key', 'access-key=>qz7left — отказ'],
    ['subscription header', 'Ocp-Apim-Subscription-Key:\tqz7left — отказ'],
    ['custom header', 'X-Service-Api-Key:=qz7left — отказ'],
    ['driver shorthand', 'PASSWD=qz7left qz7right;UID=reader — отказ'],
    ['driver password suffix', 'ProxyPWD:=qz7left qz7right;UID=reader — отказ'],
    ['localized driver password', 'Пароль\t=>\tqz7left qz7right;UID=reader — отказ'],
    ['multiline quoted field', 'token="qz7left\nqz7right" — отказ'],
    ['private-key mask survives an overlapping multiline field', privateKeyWithField],
    ['escaped closer on the first line', 'token="qz7left\\\"\nqz7right" — отказ'],
    ['escaped closer on the second line', 'token="qz7left\n\\\" qz7right" — отказ'],
    ['multiline typographic field', 'secret-key=«qz7left\nqz7right» — отказ'],
    ['quoted assignment', 'secret_key="qz7left\\\" qz7right" — отказ'],
    ['authorization header', 'Authorization:\tToken qz7left qz7right\n— отказ'],
    ['alternate header separator', 'Authorization=>Token qz7left qz7right\n— отказ'],
    ['cookie with a user address', 'Cookie:user=qz7left@example.test; second=qz7right\n— отказ'],
    ['Oracle Easy Connect', 'Oracle qz7user/qz7left=qz7right@//qz7host:1521/qz7path — отказ'],
    ['JSON credentials', '{"Authorization":"Token qz7left qz7right","pass":"qz7left","Cookie":"qz7right","credentials":{"user":"qz7left","password":"qz7right"},"session_id":"qz7left","status":403} — отказ', sides, ['— отказ']],
    ['escaped JSON credentials', String.raw`{\"Authorization\":\"Token qz7left qz7right\",\"Cookie\":\"qz7left\",\"credentials\":[\"qz7right\"],\"session_id\":\"qz7left\",\"status\":403} — отказ`],
    ['escaped JSON and escaped quote inside a value', String.raw`{\n\t\"credentials\"\n:\t{\"password\":\"qz7left\\\" qz7right\"},\n\"status\":403\n} — отказ`],
    ['Azure Storage account key', `DefaultEndpointsProtocol=https;AccountName=fixture;AccountKey=${sides.join('')}==;EndpointSuffix=core.windows.net — отказ`],
    ['Cosmos DB key assignments', `masterKey=${sides[0]} primaryMasterKey=${sides[1]} — отказ`],
    ['Cosmos DB keys as JSON', `{"masterKey":"${sides[0]}","primaryMasterKey":"${sides[1]}","status":403} — отказ`, sides, ['— отказ']],
    ['joined secret key assignment', `SECRETKEY=${sides[0]} — отказ`],
    ['joined secret key as JSON', `{"secretkey":"${sides[1]}","status":403} — отказ`, sides, ['— отказ']],
    ['qualified Cosmos DB key', `cfg.primaryReadonlyMasterKey:${sides[0]} — отказ`],
    ['userinfo-shaped text inside a quoted field', 'token:"qz7left:part@fixture qz7right" — отказ'],
    ['proxy Digest response', 'Proxy-Authorization: Digest username="fixture", response="qz7leftqz7right"\n— отказ'],
    ['value on the next line', 'token:\r\n\tqz7leftqz7right — отказ'],
    ['quoted Oracle Easy Connect password', 'CONNECT qz7user/"qz7left and /private/path@ qz7right"@//qz7host:1521/qz7path — отказ',
      ['qz7user', 'qz7host', 'qz7path', ...sides], ['CONNECT ']],
    ['Oracle host with a file-like suffix', 'CONNECT qz7user/qz7left@qz7host.csv — отказ', ['qz7user', 'qz7host', ...sides]],
    ['Oracle port after a file-like host', 'Файл qz7user/qz7left@qz7host.csv:1521 — отказ', ['qz7user', 'qz7host', ...sides]],
    ['userinfo with a sub-delimiter pair', 'qz7user:qz7left;param=qz7right@qz7host — отказ', ['qz7user', 'qz7host', ...sides]],
  ].map(([label, message, secrets = sides, keep = ['— отказ',
    ...message.includes('UID=') ? [';UID=reader'] : [], ...message.includes('403') ? ['status', '403'] : []]]) => (
    {label, message, secrets, keep})),
  authority: variants('authority', [
    ['schemeless user info', character => `qz7user:qz7left${character}qz7right@qz7host.example.test/qz7path`,
      ['qz7user', 'qz7host', 'qz7path', ...sides]],
    ['schemeless user info with colons', character => `qz7user:qz7left${character}qz7middle:qz7right:qz7tail@qz7host.example.test/qz7path`,
      ['qz7user', 'qz7host', 'qz7path', 'qz7middle', 'qz7tail', ...sides]],
    ['Oracle connect string', character => `qz7user/qz7left${character}qz7right@qz7host`,
      ['qz7user', 'qz7host', ...sides]],
  ], {allowed: (kind, character) => !hasSpace(kind, character) && !/[&;]/.test(character)}),
  session: variants('session query', [
    ['relative session ID', character => `api/v1/data?sessionid=qz7left${character}qz7right&page=2`, sides],
    ['bare OAuth code', character => `callback?code=qz7left${character}qz7right&state=1`, sides],
  ], {allowed: (kind, character) => !/[\s&#]/.test(character)}),
};
// A known value at the start, middle or end of a secret must not end it early.
nativeErrorRedactionClasses.known = Object.values(nativeErrorRedactionClasses).flat()
  .filter(variant => /, (?:apostrophe|ampersand|semicolon|own closer and space), /.test(variant.label))
  .flatMap(variant => [['prefix', 'qz7left', nativeErrorKnownValue], ['middle', 'qz7left', `qz7left-${nativeErrorKnownValue}`],
    ['suffix', 'qz7right', nativeErrorKnownValue]].map(([placement, from, to]) => ({...variant,
    label: `${variant.label}, known value as ${placement}`, message: variant.message.replaceAll(from, to),
    secrets: [...variant.secrets, nativeErrorKnownValue]})));

// A sensitive key's value runs to whitespace, or through its closing quote.
function fieldVariants() {
  const keys = ['token=', 'access_token=', 'api_key: ', 'client_secret=', 'secret=', 'sessionid=', 'пароль: ', '"token": '];
  return keys.flatMap(key => kinds.flatMap(kind => characters(kind)
    .filter(([, character]) => kind[1] || !hasSpace(kind, character))
    .flatMap(([characterName, character]) => positions.map(([positionName, position]) => {
      const placed = position(`${key}${kind[1]}qz7left${character}qz7right${kind[2]}`, kinds[5]);
      return {label: `field: ${key.trim()} ${kind[0]} value, ${characterName}, ${positionName}`,
        message: placed.message + next, secrets: sides, keep: [...placed.before, ...placed.after, next.trim()]};
    }))));
}

// Driver values follow ODBC braces and ADO.NET quotes; typographic marks are
// treated as quotes too. Anything else ends at `;` or the line end.
function driverVariants() {
  const syntaxes = [
    ['unquoted', character => `qz7left${character}qz7right`, character => !character.includes(';')],
    ['braces', character => `{qz7left${character.replaceAll('}', '}}')}qz7right}`],
    ['ADO.NET double quotes', character => `"qz7left${character.replaceAll('"', '""')}qz7right"`],
    ['ADO.NET single quotes', character => `'qz7left${character.replaceAll("'", "''")}qz7right'`],
    ...kinds.slice(2, 5).map(kind => [kind[0], character => `${kind[1]}qz7left${character}qz7right${kind[2]}`,
      () => true, [['own closer and space', kind[2] + ' '], ['own closer and semicolon', kind[2] + ';']]]),
  ];
  const keys = ['PWD=', 'Password=', 'pwd = ', 'PASSWORD='];
  const places = [
    ['start', value => `${value};UID=reader;Database=sales`, [], ['UID=reader;Database=sales']],
    ['middle', value => `Driver={SQL Server};Server=db.local;UID=reader;${value};Database=sales — ошибка входа`,
      ['Driver={SQL Server};Server=db.local;UID=reader;'], [';Database=sales — ошибка входа']],
    ['end', value => `Ошибка входа: UID=reader;${value}`, ['Ошибка входа: UID=reader;'], []],
  ];
  return keys.flatMap(key => syntaxes.flatMap(([syntax, value, allowed = () => true, own = []]) =>
    [...characters(kinds[5]), ['closing brace', '}'], ['backslash', '\\'], ['tab', '\t'], ...own]
      .filter(([, character]) => allowed(character))
      .flatMap(([characterName, character]) => places.map(([place, message, before, after]) => ({
        label: `driver: ${key.trim()} ${syntax}, ${characterName}, ${place}`,
        message: message(key + value(character)) + next, secrets: sides, keep: [...before, ...after, next.trim()]})))));
}

// A variant fails when a secret fragment remains or a kept fragment is lost.
export function nativeErrorRedactionFailures(variants, redacted) {
  return variants.flatMap((variant, index) => {
    const output = redacted(variant, index);
    const leaked = variant.secrets.filter(secret => output.includes(secret));
    const lost = variant.keep.filter(fragment => !output.includes(fragment));
    return leaked.length || lost.length ? [{label: variant.label, leaked, lost, output}] : [];
  });
}
