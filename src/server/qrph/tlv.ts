import "server-only";

export type TlvNode = { tag: string; length: number; value: string };

/**
 * Lengths count characters. Some issuers count UTF-8 bytes instead, which only
 * differs when a name has a letter like "ñ", so that reading is tried second.
 */
export function parseTlv(input: string): TlvNode[] {
  try {
    return readNodes(input);
  } catch (err) {
    const bytes = Buffer.from(input, "utf8");
    if (bytes.length === input.length) throw err;
    return readNodes(bytes.toString("latin1")).map((node) => ({
      ...node,
      value: Buffer.from(node.value, "latin1").toString("utf8"),
    }));
  }
}

function readNodes(input: string): TlvNode[] {
  const nodes: TlvNode[] = [];
  let i = 0;
  while (i < input.length) {
    if (i + 4 > input.length) throw new Error(`TLV truncated at position ${i}`);
    const tag = input.slice(i, i + 2);
    const lenStr = input.slice(i + 2, i + 4);
    if (!/^\d{2}$/.test(tag)) throw new Error(`Invalid TLV tag "${tag}" at position ${i}`);
    if (!/^\d{2}$/.test(lenStr)) throw new Error(`Invalid TLV length "${lenStr}" at position ${i}`);
    const length = Number(lenStr);
    const start = i + 4;
    const end = start + length;
    if (end > input.length) throw new Error(`TLV value overrun at tag ${tag}`);
    nodes.push({ tag, length, value: input.slice(start, end) });
    i = end;
  }
  return nodes;
}

/** Throws on a repeated tag: which of the two counts would be a guess. */
export function toMap(nodes: TlvNode[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const { tag, value } of nodes) {
    if (tag in map) throw new Error(`TLV tag ${tag} appears twice`);
    map[tag] = value;
  }
  return map;
}

export function parseTemplate(value: string): Record<string, string> {
  return toMap(parseTlv(value));
}
