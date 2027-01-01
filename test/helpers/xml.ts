// Whether other programs can open a file as XML: Node has no parser for it.

const ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/;
const SKIP = /^<(?:\?[^]*?\?|!--[^]*?--|!DOCTYPE[^>[]*)>/;
const TAG = /^<(\/?)([A-Za-z_][\w.-]*(?::[\w.-]+)?)((?:\s+[\w.-]+(?::[\w.-]+)?\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/;

/** Throws at the first place where a text is not XML: tags that do not pair, a bare & or <, a prefix nobody declared. Returns the number of elements. */
export function checkXml(text: string): number {
  const open: { name: string; prefixes: string[] }[] = [];
  let count = 0;
  let roots = 0;
  const wrong = (why: string, at: number): never => {
    throw new Error(`not XML: ${why} near ${JSON.stringify(text.slice(Math.max(0, at - 40), at + 60))}`);
  };
  const known = (name: string, at: number): void => {
    const [prefix, local] = name.split(':');
    if (local && prefix !== 'xml' && prefix !== 'xmlns' && !open.some((o) => o.prefixes.includes(prefix))) wrong(`the prefix "${prefix}" is not declared`, at);
  };
  for (let i = 0; i < text.length; ) {
    if (text[i] !== '<') {
      const end = text.indexOf('<', i) < 0 ? text.length : text.indexOf('<', i);
      const words = text.slice(i, end);
      const bare = ENTITY.exec(words);
      if (bare) wrong('a bare &', i + bare.index);
      // eslint-disable-next-line no-control-regex
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(words)) wrong('a control character', i);
      if (!open.length && words.trim()) wrong('text outside the root', i);
      i = end;
      continue;
    }
    const rest = text.slice(i, i + 4_000_000);
    const skipped = SKIP.exec(rest);
    if (skipped) {
      i += skipped[0].length;
      continue;
    }
    const tag = TAG.exec(rest);
    if (!tag) return wrong('a broken tag', i);
    const [whole, closes, name, attributes, empty] = tag;
    if (closes) {
      if (open.pop()?.name !== name) wrong(`</${name}> closes something else`, i);
    } else {
      if (!open.length && ++roots > 1) wrong('a second root', i);
      count++;
      const names = [...attributes.matchAll(/([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g)];
      if (names.some((a) => ENTITY.test(a[2]))) wrong('a bare & in an attribute', i);
      if (new Set(names.map((a) => a[1])).size !== names.length) wrong('the same attribute twice', i);
      open.push({ name, prefixes: names.filter((a) => a[1].startsWith('xmlns:')).map((a) => a[1].slice(6)) });
      for (const n of [name, ...names.map((a) => a[1])]) known(n, i);
      if (empty) open.pop();
    }
    i += whole.length;
  }
  if (open.length) wrong(`<${open.at(-1)!.name}> is never closed`, text.length);
  if (!roots) wrong('no element', 0);
  return count;
}
