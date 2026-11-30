export const driverPasswordCases = [
  ['double quotes', 'Password="fixture double"";masked double tail";UID=reader', 'Password= [redacted];UID=reader'],
  ['single quotes', "PWD='fixture single'';masked single tail';UID=reader", '[redacted];UID=reader'],
  ['double quote after backslash', String.raw`Password="fixture double\"";masked backslash tail";UID=reader`, 'Password= [redacted];UID=reader'],
  ['single quote after backslash', String.raw`PWD='fixture single\'';masked backslash tail';UID=reader`, '[redacted];UID=reader'],
  ['double-quoted multiline', 'Password="fixture double;\nmasked newline tail";UID=reader', 'Password= [redacted];UID=reader'],
  ['single-quoted multiline', "PWD='fixture single;\r\nmasked newline tail';UID=reader", '[redacted];UID=reader'],
  ['literal trailing backslash', String.raw`Password="fixture trailing\";UID=reader`, 'Password= [redacted];UID=reader'],
];
