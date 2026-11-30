import {posix, win32} from 'node:path';

export const nativeErrorRedactionCases = [
  ['double quotes', 'Password="fixture double"";masked double tail";UID=reader', 'Password= [redacted];UID=reader'],
  ['single quotes', "PWD='fixture single'';masked single tail';UID=reader", '[redacted];UID=reader'],
  ['double quote after backslash', String.raw`Password="fixture double\"";masked backslash tail";UID=reader`, 'Password= [redacted];UID=reader'],
  ['single quote after backslash', String.raw`PWD='fixture single\'';masked backslash tail';UID=reader`, '[redacted];UID=reader'],
  ['double-quoted multiline', 'Password="fixture double;\nmasked newline tail";UID=reader', 'Password= [redacted];UID=reader'],
  ['single-quoted multiline', "PWD='fixture single;\r\nmasked newline tail';UID=reader", '[redacted];UID=reader'],
  ['literal trailing backslash', String.raw`Password="fixture trailing\";UID=reader`, 'Password= [redacted];UID=reader'],
  ['escaped quote before semicolon', String.raw`Password="fixture legacy\";masked legacy tail";UID=reader`, 'Password= [redacted];UID=reader'],
  ['apostrophe in quoted Windows profile',
    `Error opening '${win32.join('C:\\','Users',"Fixture's Profile",'masked-tail.txt')}'`,
    "Error opening '[путь скрыт]'"],
  ['apostrophe in quoted Unix profile',
    `Error opening '${posix.join('/','home',"Fixture's Profile",'masked-tail.txt')}'`,
    "Error opening '[путь скрыт]'"],
  ['semicolon in unquoted Windows profile',
    `Error opening ${win32.join('C:\\','Users','Fixture;Profile','masked-tail.txt')}\nNext diagnostic`,
    'Error opening [путь скрыт]\nNext diagnostic'],
];
