// Just enough XML reading for the parts of a .pptx file: elements, attributes
// and text, in document order. No DTDs or namespaces; names keep their prefix.

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const TOKEN =
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function decode(text: string): string {
  return text.replace(
    /&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g,
    (_, entity: string) => {
      if (entity[0] === "#") {
        const code =
          entity[1] === "x"
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        // One bad character shouldn't stop a whole deck from importing.
        return code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
      }
      return { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[
        entity as "lt"
      ];
    },
  );
}

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "", attrs: {}, children: [], text: "" };
  const stack = [root];
  for (const [, cdata, close, open, attrs, selfClose, text] of xml.matchAll(
    TOKEN,
  )) {
    const current = stack[stack.length - 1];
    if (cdata !== undefined) current.text += cdata;
    else if (text !== undefined) current.text += decode(text);
    else if (close !== undefined) {
      if (stack.length > 1) stack.pop();
    } else if (open !== undefined) {
      const node: XmlNode = { name: open, attrs: {}, children: [], text: "" };
      for (const [, key, double, single] of (attrs ?? "").matchAll(ATTR))
        node.attrs[key] = decode(double ?? single);
      current.children.push(node);
      if (!selfClose) stack.push(node);
    }
  }
  return root;
}

// The first child with this name, following a path of names.
export function child(
  node: XmlNode | undefined,
  ...path: string[]
): XmlNode | undefined {
  for (const name of path) node = node?.children.find((c) => c.name === name);
  return node;
}

export function children(node: XmlNode | undefined, name: string): XmlNode[] {
  return node?.children.filter((c) => c.name === name) ?? [];
}
