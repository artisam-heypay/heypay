import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lexer, type Token, type Tokens } from "marked";

export type DocSection = { id: string; title: string; tokens: Token[] };
export type Quickstart = { title: string; intro: Token[]; sections: DocSection[] };

export const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Splits a guide at its second-level headings. */
export function parseQuickstart(markdown: string): Quickstart {
  const [first, ...rest] = lexer(markdown);
  if (first?.type !== "heading" || first.depth !== 1) {
    throw new Error("The quick start must begin with its title.");
  }
  const guide: Quickstart = { title: (first as Tokens.Heading).text, intro: [], sections: [] };
  for (const token of rest) {
    if (token.type === "heading" && token.depth === 2) {
      const { text } = token as Tokens.Heading;
      guide.sections.push({ id: slug(text), title: text, tokens: [] });
    } else {
      (guide.sections.at(-1)?.tokens ?? guide.intro).push(token);
    }
  }
  return guide;
}

export const readQuickstart = (): Quickstart =>
  parseQuickstart(readFileSync(join(process.cwd(), "docs/api/quickstart.md"), "utf8"));
