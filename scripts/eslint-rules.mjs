// Local ESLint rules for SetView (eslint.config.js).
//
// setview/no-unescaped-html: everything written to an HTML sink (innerHTML,
// outerHTML, insertAdjacentHTML, document.write) must be markup the code wrote
// itself. Each interpolated value has to be one of:
//   - a call to an escaper (escapeHtml, escapeAttr, escapeXml, sanitizeCssColor,
//     encodeURIComponent) or to a function named *Html (returns trusted markup);
//   - a literal, or a nested template / concatenation / ternary / `a ?? b` /
//     `xs.map(x => `...`).join('')` whose parts follow these same rules;
//   - by its TypeScript type, a number, boolean, null/undefined, or a union of
//     string literals (an enum-like field such as 'casement' | 'sash');
//   - a number or date formatted (toFixed, toLocaleString, ...), or a safe
//     string transformed (toUpperCase, padStart, replace with a literal, ...);
//   - a `const` in the same file whose initializer follows these rules.
// A plain `string` (a scene name, a note, an AI answer, a file name) must go
// through escapeHtml. Needs type information (parserOptions.projectService).

const SINK_PROPS = new Set(['innerHTML', 'outerHTML']);
const ESCAPERS = new Set(['escapeHtml', 'escapeAttr', 'escapeXml', 'sanitizeCssColor', 'encodeURIComponent']);
/** Methods that turn a number, boolean or Date into text with no markup characters. */
const FORMATTERS = new Set([
  'toFixed',
  'toPrecision',
  'toExponential',
  'toString',
  'toLocaleString',
  'toLocaleDateString',
  'toLocaleTimeString',
  'toISOString',
  'toUTCString',
]);
/** String methods whose result is safe when the string and every argument are. */
const SAFE_TRANSFORMS = new Set(['toUpperCase', 'toLowerCase', 'trim', 'trimStart', 'trimEnd', 'padStart', 'padEnd', 'replace', 'replaceAll', 'slice', 'substring', 'repeat']);

/** @type {import('eslint').Rule.RuleModule} */
const noUnescapedHtml = {
  meta: {
    type: 'problem',
    docs: { description: 'HTML sinks only take escaped or typed-safe interpolations' },
    messages: {
      unsafe:
        '{{sink}} gets `{{text}}` ({{type}}), which may carry markup. Wrap it in escapeHtml(), or build the nodes with textContent.',
    },
    schema: [],
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    if (!services?.program || !services.esTreeNodeToTSNodeMap) {
      throw new Error('setview/no-unescaped-html needs type information (parserOptions.projectService)');
    }
    const checker = services.program.getTypeChecker();

    const typeIsSafe = (type) => {
      const flags = type.getFlags();
      // TypeFlags: Any 1, Unknown 2, String 4, Number 8, Boolean 16, Enum 32, BigInt 64,
      // StringLiteral 128, NumberLiteral 256, BooleanLiteral 512, EnumLiteral 1024,
      // BigIntLiteral 2048, Undefined 32768, Null 65536, Void 16384, Never 131072.
      if (flags & (1 | 2 | 4)) return false; // any, unknown, string
      if (type.isUnion()) return type.types.every(typeIsSafe);
      if (type.isIntersection()) return type.types.some(typeIsSafe);
      const SAFE = 8 | 16 | 32 | 64 | 128 | 256 | 512 | 1024 | 2048 | 16384 | 32768 | 65536 | 131072;
      return (flags & SAFE) !== 0;
    };

    const calleeName = (call) => {
      const c = call.callee;
      if (c.type === 'Identifier') return c.name;
      if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
      return null;
    };

    /** The first unsafe part of `node`, or null when all of it is safe. */
    const unsafePart = (node) => {
      switch (node.type) {
        case 'Literal':
          return null;
        case 'TemplateLiteral':
          for (const e of node.expressions) {
            const bad = unsafePart(e);
            if (bad) return bad;
          }
          return null;
        case 'BinaryExpression':
          if (node.operator !== '+') return typeSafe(node) ? null : node;
          return unsafePart(node.left) ?? unsafePart(node.right);
        case 'ConditionalExpression':
          return unsafePart(node.consequent) ?? unsafePart(node.alternate);
        case 'LogicalExpression':
          // `cond && '<b>x</b>'`: the left side only renders when it is falsy (false, '', 0, null).
          return (node.operator === '&&' ? null : unsafePart(node.left)) ?? unsafePart(node.right);
        case 'TSAsExpression':
        case 'TSNonNullExpression':
          return typeSafe(node) ? null : unsafePart(node.expression);
        case 'Identifier': {
          if (typeSafe(node)) return null;
          // A const in this file: judge (and point at) its initializer.
          const inner = constInitUnsafe(node);
          return inner === undefined ? node : inner;
        }
        case 'CallExpression': {
          const name = calleeName(node);
          if (name && (ESCAPERS.has(name) || /Html$/.test(name))) return null;
          // String(x): as safe as x.
          if (node.callee.type === 'Identifier' && name === 'String' && node.arguments.length === 1) {
            return unsafePart(node.arguments[0]);
          }
          if (node.callee.type === 'MemberExpression' && name) {
            const obj = node.callee.object;
            if (FORMATTERS.has(name) && formatsWithoutMarkup(obj)) return null;
            if (SAFE_TRANSFORMS.has(name)) {
              const bad = unsafePart(obj);
              if (bad) return bad;
              for (const a of node.arguments) {
                if (a.type === 'Literal' && a.regex) continue;
                const badArg = unsafePart(a);
                if (badArg) return badArg;
              }
              return null;
            }
          }
          // xs.map((x) => `...`).join('')
          if (name === 'join' && node.callee.type === 'MemberExpression' && node.callee.object.type === 'CallExpression') {
            const inner = node.callee.object;
            if (calleeName(inner) === 'map' && inner.arguments[0]) {
              const bad = returnsUnsafe(inner.arguments[0]);
              if (bad !== undefined) return bad;
            }
          }
          return typeSafe(node) ? null : node;
        }
        default:
          return typeSafe(node) ? null : node;
      }
    };

    /** For a map callback: null when every returned value is safe, the bad node, or undefined if not a function. */
    const returnsUnsafe = (fn) => {
      if (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression') return undefined;
      if (fn.body.type !== 'BlockStatement') return unsafePart(fn.body);
      let bad = null;
      const walk = (n) => {
        if (bad || !n || typeof n.type !== 'string') return;
        if (n !== fn.body && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration')) return;
        if (n.type === 'ReturnStatement' && n.argument) bad = unsafePart(n.argument);
        for (const k of Object.keys(n)) {
          if (k === 'parent') continue;
          const v = n[k];
          if (Array.isArray(v)) v.forEach(walk);
          else if (v && typeof v.type === 'string') walk(v);
        }
      };
      walk(fn.body);
      return bad;
    };

    /** A number, bigint, boolean or Date: what toFixed / toLocaleString turn into plain text. */
    const formatsWithoutMarkup = (node) => {
      const tsNode = services.esTreeNodeToTSNodeMap.get(node);
      if (!tsNode) return false;
      const type = checker.getTypeAtLocation(tsNode);
      const ok = (t) => {
        if (t.isUnion()) return t.types.every(ok);
        if (typeIsSafe(t)) return true;
        return t.getSymbol()?.getName() === 'Date';
      };
      return ok(type);
    };

    /**
     * For a `const` declared in this file: null when its initializer is safe,
     * else the unsafe part of the initializer. Undefined when `id` is not such
     * a const (a let, a parameter, an import), which the caller reports as is.
     */
    const following = new Set();
    const constInitUnsafe = (id) => {
      const tsNode = services.esTreeNodeToTSNodeMap.get(id);
      const sym = tsNode && checker.getSymbolAtLocation(tsNode);
      const decl = sym?.valueDeclaration;
      if (!decl || decl.getSourceFile() !== tsNode.getSourceFile() || following.has(decl)) return undefined;
      const list = decl.parent;
      // VariableDeclaration under a `const` VariableDeclarationList (flag 2 = Const).
      if (!decl.initializer || !list || (list.flags & 2) === 0) return undefined;
      const init = services.tsNodeToESTreeNodeMap.get(decl.initializer);
      if (!init) return undefined;
      following.add(decl);
      try {
        return unsafePart(init);
      } finally {
        following.delete(decl);
      }
    };

    const typeSafe = (node) => {
      const tsNode = services.esTreeNodeToTSNodeMap.get(node);
      return tsNode ? typeIsSafe(checker.getTypeAtLocation(tsNode)) : false;
    };

    const report = (sink, node) => {
      const bad = unsafePart(node);
      if (!bad) return;
      const tsNode = services.esTreeNodeToTSNodeMap.get(bad);
      const type = tsNode ? checker.typeToString(checker.getTypeAtLocation(tsNode)) : 'unknown';
      const text = context.sourceCode.getText(bad).replace(/\s+/g, ' ').slice(0, 60);
      context.report({ node: bad, messageId: 'unsafe', data: { sink, text, type } });
    };

    return {
      AssignmentExpression(node) {
        const l = node.left;
        if (l.type === 'MemberExpression' && !l.computed && l.property.type === 'Identifier' && SINK_PROPS.has(l.property.name)) {
          report(l.property.name, node.right);
        }
      },
      CallExpression(node) {
        const name = calleeName(node);
        if (name === 'insertAdjacentHTML' && node.arguments[1]) report('insertAdjacentHTML', node.arguments[1]);
        if ((name === 'write' || name === 'writeln') && node.callee.type === 'MemberExpression') {
          const obj = node.callee.object;
          if (obj.type === 'Identifier' && obj.name === 'document' && node.arguments[0]) report(`document.${name}`, node.arguments[0]);
        }
      },
    };
  },
};

export default {
  meta: { name: 'setview' },
  rules: { 'no-unescaped-html': noUnescapedHtml },
};
