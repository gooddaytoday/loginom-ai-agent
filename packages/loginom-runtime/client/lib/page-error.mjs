// An error thrown inside the page arrives with the name of the browser call and the stack of its evaluation. The reason is
// for the model; the stack says nothing to it. Loginom's own texts, a script error with its lines included, stay as they are.
export const plainPageError=text=>String(text).replace(/\n\s*at [^\n;]*(?:eval at evaluate|UtilityScript)[^\n;]*/g,'')
  .replace(/\b(?:locator|page|elementHandle|jsHandle|frame)\.(?:evaluate|evaluateAll|evaluateHandle): (?:Error: )?/g,'');
