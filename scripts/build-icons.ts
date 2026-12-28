// scripts/build-icons.ts: draws src/assets/icons.svg from the names in src/lib/icons.ts.
import { writeFile } from "node:fs/promises";
import { ICONS } from "../src/lib/icons";

const SOURCE = "https://unpkg.com/@phosphor-icons/core@2.1.1/assets";

async function symbol(id: string, path: string): Promise<string> {
  const res = await fetch(`${SOURCE}/${path}.svg`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  const inner = /<svg[^>]*>(.*)<\/svg>/s.exec(await res.text())?.[1];
  if (!inner) throw new Error(`${path}: not an SVG`);
  return `<symbol id="${id}" viewBox="0 0 256 256">${inner}</symbol>`;
}

const symbols: string[] = [];
for (const [name, icon] of Object.entries(ICONS)) {
  symbols.push(await symbol(name, `bold/${icon}-bold`));
  symbols.push(await symbol(`${name}-filled`, `fill/${icon}-fill`));
}
await writeFile(
  "src/assets/icons.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><!-- Phosphor Icons, MIT License, (c) 2023 Phosphor Icons. Made by scripts/build-icons.ts. -->\n${symbols.join("\n")}\n</svg>\n`,
);
console.log(`${symbols.length} symbols`);
