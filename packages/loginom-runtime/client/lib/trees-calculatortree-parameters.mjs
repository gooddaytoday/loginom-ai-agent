import {parse, tokenizer} from 'acorn';

export const treeCalculatorType = 'trees.calculator';
export const treeExpressionButtons = Object.freeze({move_up: 'btnExprUp', move_down: 'btnExprDown', delete: 'btnDelExpr'});
const namePattern = '^[A-Za-z_][A-Za-z0-9_]{0,127}$';

const expressionName = {type: 'string', pattern: namePattern, description: 'Exact unique technical name in the expression list.'};
export const treeCalculatorParametersSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tree_expression: {
      description: 'Edit JavaScript, or move or delete one existing expression.',
      oneOf: [{
        type: 'object',
        additionalProperties: false,
        required: ['code'],
        properties: {
          name: expressionName,
          code: {type: 'string', minLength: 1, maxLength: 2048, description: 'Native JavaScript expression or function body with return, using LF line endings.'},
        },
      }, {
        type: 'object',
        additionalProperties: false,
        required: ['action', 'name'],
        properties: {
          name: expressionName,
          action: {type: 'string', enum: Object.keys(treeExpressionButtons), description: 'Move one position in order, or delete this exact expression.'},
        },
      }],
    },
  },
};

export function requireTreeCalculator(condition, message) {
  if (!condition) throw Error(message);
}

export function validateTreeCalculatorParameters(parameters, mode, request) {
  const need = requireTreeCalculator;
  need(mode === 'javascript', 'Tree calculator requires javascript mode');
  need(parameters && typeof parameters === 'object' && !Array.isArray(parameters)
    && Object.keys(parameters).every(key => key === 'tree_expression'), 'Only parameters.tree_expression is supported');
  need(!request.variable_inputs?.length && !request.bindings?.length && !request.read?.variable_ports?.length,
    'Tree calculator stage 1 does not support variables or control bindings');
  need(request.mappings?.length === 0, 'Tree calculator uses native default mapping');
  need(request.inputs?.length <= 1 && request.inputs.every(link => link.input === 0)
    && (request.target.kind !== 'new' || request.inputs.length === 1), 'Connect one tree to input 0');
  need(!request.inputs.some(link => link.replace_existing === true), 'Tree link replacement is outside the expression editor');
  const ports = request.read?.ports;
  need(Array.isArray(ports) && (ports.length === 0 || request.finish === 'execute' && ports.length === 1 && ports[0] === 0),
    'Tree calculator reads output 0 after Execute');

  if (!Object.hasOwn(parameters, 'tree_expression')) {
    need(request.target.kind === 'existing' && request.finish !== 'done', 'Provide code for a new native Expr1, or supply an explicit edit to commit with Done');
    return;
  }
  const expression = parameters.tree_expression;
  need(expression && typeof expression === 'object' && !Array.isArray(expression)
    && Object.keys(expression).every(key => ['name', 'code', 'action'].includes(key)), 'tree_expression accepts a name with code or an action');
  need(request.target.kind === 'new' ? expression.name === undefined : typeof expression.name === 'string' && new RegExp(namePattern).test(expression.name),
    'Provide the exact unique expression name on an existing node, or omit it for the new native Expr1');
  if (Object.hasOwn(expression, 'action')) {
    need(request.target.kind === 'existing' && Object.hasOwn(treeExpressionButtons, expression.action)
      && !Object.hasOwn(expression, 'code'), 'Choose one expression list action on an existing node');
    return;
  }
  need(typeof expression.code === 'string' && expression.code.trim() && expression.code.length <= 2048
    && !/[\r\0]/.test(expression.code) && expression.code.split('\n').length <= 128,
    'Tree expression code requires 1–2048 characters, at most 128 LF lines');
  verifyTreeCalculatorSource(expression.code);
}

function treePropertyReads(code) {
  const reads = new Set();
  let syntax;
  try {
    syntax = parse(code, {ecmaVersion: 'latest', allowReturnOutsideFunction: true});
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return reads;
  }
  const visit = (node, reading) => {
    if (reading && node.type === 'MemberExpression' && !node.computed) {
      let root = node.object;
      while (root.type === 'MemberExpression' || root.type === 'ChainExpression') {
        root = root.type === 'MemberExpression' ? root.object : root.expression;
      }
      if (root.type === 'Identifier' && root.name === '$Root') reads.add(node.property.start);
    }
    for (const [key, value] of Object.entries(node)) {
      const readChild = reading && key !== 'callee' && key !== 'tag'
        && !(key === 'left' && ['AssignmentExpression', 'ForInStatement', 'ForOfStatement'].includes(node.type))
        && !(key === 'argument' && (node.type === 'UpdateExpression' || node.operator === 'delete'));
      for (const child of Array.isArray(value) ? value : [value]) {
        if (typeof child?.type === 'string') visit(child, readChild);
      }
    }
  };
  visit(syntax, true);
  return reads;
}

// Keep native syntax diagnostics. Only parsed tree property reads exempt a
// reserved token from the existing feature check.
export function verifyTreeCalculatorSource(code) {
  const tokens = tokenizer(code, {ecmaVersion: 'latest'});
  let propertyReads;
  for (;;) {
    let token;
    try {
      token = tokens.getToken();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const tail = code.slice(Number.isInteger(error.pos) ? Math.max(0, error.pos) : 0);
      requireTreeCalculator(!/\b(?:require|import|export|Promise)\b/.test(tail),
        'Tree calculator stage 1 does not support modules, promises or input variables');
      return;
    }
    if (token.type.label === 'eof') return;
    const name = token.value ?? token.type.keyword;
    if ((token.type.label === 'name' || token.type.keyword) && ['require', 'import', 'export', 'Promise'].includes(name)) {
      propertyReads ??= treePropertyReads(code);
      requireTreeCalculator(propertyReads.has(token.start),
        'Tree calculator stage 1 does not support modules, promises or input variables');
    }
  }
}
