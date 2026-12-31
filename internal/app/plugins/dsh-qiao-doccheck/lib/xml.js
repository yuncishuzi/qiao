/**
 * 够 Office XML 用的最小 XML 解析：标签、属性、文本，不管命名空间声明（按带前缀的原名认，如 `w:p`）。
 * 不配对的标签、看不懂的片段直接抛错：调用方把它记成「文件打不开」。
 */

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function decode(text) {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, code) => {
    if (code === "lt") return "<";
    if (code === "gt") return ">";
    if (code === "amp") return "&";
    if (code === "quot") return '"';
    if (code === "apos") return "'";
    const n = code[1] === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
    try {
      return String.fromCodePoint(n);
    } catch {
      return "";
    }
  });
}

/**
 * @param source - XML 文本。
 * @returns 根节点 `{ name: "#document", attrs: {}, children }`；元素节点 `{ name, attrs, children }`，文本节点 `{ text }`。
 */
export function parseXml(source) {
  const root = { name: "#document", attrs: {}, children: [] };
  const stack = [root];
  let at = 0;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(source); m !== null; m = TOKEN.exec(source)) {
    if (m.index !== at) throw new Error("malformed XML");
    at = TOKEN.lastIndex;
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.children.push({ text: m[1] });
    else if (m[2] !== undefined) {
      if (top.name !== m[2]) throw new Error(`malformed XML: </${m[2]}> closes <${top.name}>`);
      stack.pop();
    } else if (m[3] !== undefined) {
      const attrs = {};
      ATTR.lastIndex = 0;
      for (let a = ATTR.exec(m[4] ?? ""); a !== null; a = ATTR.exec(m[4] ?? "")) attrs[a[1]] = decode(a[2] ?? a[3] ?? "");
      const node = { name: m[3], attrs, children: [] };
      top.children.push(node);
      if (m[5] !== "/") stack.push(node);
    } else if (m[6] !== undefined) {
      if (stack.length > 1) top.children.push({ text: decode(m[6]) });
      else if (m[6].trim() !== "") throw new Error("malformed XML: text outside the root element");
    }
  }
  if (at !== source.length) throw new Error("malformed XML");
  if (stack.length !== 1) throw new Error(`malformed XML: <${stack[stack.length - 1].name}> is not closed`);
  if (!root.children.some((child) => child.name !== undefined)) throw new Error("malformed XML: no root element");
  return root;
}

/** 直接子元素里第一个叫 name 的。 */
export function child(node, name) {
  return node?.children?.find((item) => item.name === name);
}

/** 直接子元素里所有叫 name 的。 */
export function children(node, name) {
  return node?.children?.filter((item) => item.name === name) ?? [];
}

/** 文档顺序的所有后代元素（不含自己）；`names` 给了就只要这些名字。 */
export function* descendants(node, names) {
  const want = names === undefined ? undefined : new Set(Array.isArray(names) ? names : [names]);
  const stack = [...(node?.children ?? [])].reverse();
  while (stack.length > 0) {
    const item = stack.pop();
    if (item.name === undefined) continue;
    if (want === undefined || want.has(item.name)) yield item;
    for (let i = item.children.length - 1; i >= 0; i--) stack.push(item.children[i]);
  }
}

/** 第一个叫 name 的后代。 */
export function find(node, name) {
  for (const item of descendants(node, name)) return item;
  return undefined;
}

/** 节点下所有 `textTag`（w:t / a:t）的文字连起来。 */
export function textOf(node, textTag) {
  let out = "";
  for (const item of descendants(node, textTag)) {
    for (const piece of item.children) if (piece.text !== undefined) out += piece.text;
  }
  return out;
}
