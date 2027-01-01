import { Icon } from "@/components/ui/Icon";

export const MONO =
  "font-[family-name:ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation_Mono',monospace]";

const KEYWORDS =
  "async|await|catch|const|else|export|for|from|function|if|import|new|null|of|return|throw|true|try|typeof";
const PARTS: Record<string, RegExp> = {
  js: new RegExp(
    `(?<note>(?<=^|\\s)//.*|/\\*[^]*?\\*/)|(?<text>"[^"\\n]*"|\`[^\`]*\`)|(?<word>\\b(?:${KEYWORDS})\\b)`,
    "gm",
  ),
  json: /(?<word>"[^"\n]*"(?=:)|\b(?:null|true|false)\b)|(?<text>"[^"\n]*")/g,
  sh: /(?<text>"[^"\n]*"|'[^'\n]*')/g,
};
const COLOURS = {
  note: "text-on-surface-variant",
  text: "text-gain",
  word: "font-medium text-primary-ink",
};

function coloured(code: string, language: string) {
  const parts = PARTS[language];
  if (!parts) return code;
  const out: React.ReactNode[] = [];
  let end = 0;
  for (const match of code.matchAll(parts)) {
    const kind = (["note", "text", "word"] as const).find((k) => match.groups?.[k])!;
    out.push(
      code.slice(end, match.index),
      <span key={match.index} className={COLOURS[kind]}>
        {match[0]}
      </span>,
    );
    end = match.index + match[0].length;
  }
  return [...out, code.slice(end)];
}

/** Code to copy. DocsBehaviour.tsx does the work of the button. */
export function CodeBlock({
  id,
  code,
  language,
  title,
}: {
  id: string;
  code: string;
  language: string;
  title: string;
}) {
  const copies = { command: "--copy", commandfor: id };
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-outline-variant bg-surface-container-lowest">
      <figcaption className="flex items-center gap-stack-sm border-b border-outline-variant pl-stack-md text-body-sm">
        <span className={`min-w-0 flex-1 truncate ${MONO}`}>{title}</span>
        <button
          type="button"
          {...copies}
          className="group/copy order-last inline-flex min-h-11 items-center gap-1.5 rounded-lg px-stack-md font-semibold text-primary-ink -outline-offset-3 hover:bg-primary/5"
        >
          <Icon name="content_copy" className="text-lg group-data-[copied]/copy:hidden" />
          <Icon name="check" className="hidden text-lg group-data-[copied]/copy:block" />
          <span>
            Copy<span className="sr-only"> {title}</span>
          </span>
        </button>
        <span role="status" className="shrink-0 text-on-surface-variant" />
      </figcaption>
      <pre
        tabIndex={0}
        role="region"
        aria-label={`Code: ${title}`}
        className="overflow-x-auto overscroll-x-contain p-stack-md text-[13px] leading-5 text-ink -outline-offset-3"
      >
        <code id={id} className={MONO}>
          {coloured(code, language)}
        </code>
      </pre>
    </figure>
  );
}
