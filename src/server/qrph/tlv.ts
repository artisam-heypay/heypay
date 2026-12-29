import "server-only";

export type TlvNode = { tag: string; length: number; value: string };

/**
 * Lengths count characters. Some issuers count UTF-8 bytes instead, which only
 * differs when a name has a letter like "ñ". A code that reads both ways, and says
 * something else each time, is refused: PayMongo might pay the other reading.
 */
export function parseTlv(input: string): TlvNode[] {
  const bytes = Buffer.from(input, "utf8");
  if (bytes.length === input.length) return readNodes(input);
  const byBytes = attempt(() => readByteNodes(bytes));
  const byCharacters = attempt(() => readNodes(input));
  if (byBytes && byCharacters && !sameNodes(byBytes, byCharacters)) {
    throw new Error("TLV reads two ways");
  }
  return byCharacters ?? byBytes ?? readNodes(input);
}

function attempt(read: () => TlvNode[]): TlvNode[] | null {
  try {
    return read();
  } catch {
    return null;
  }
}

const sameNodes = (a: TlvNode[], b: TlvNode[]) =>
  a.length === b.length && a.every((n, i) => n.tag === b[i]!.tag && n.value === b[i]!.value);

function readByteNodes(bytes: Buffer): TlvNode[] {
  // Fatal: a length that ends inside a letter is not a reading.
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return readNodes(bytes.toString("latin1")).map((node) => ({
    ...node,
    value: utf8.decode(Buffer.from(node.value, "latin1")),
  }));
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
