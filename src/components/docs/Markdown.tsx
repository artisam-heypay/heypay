import { Fragment, type ReactNode } from "react";
import { lexer, type Token, type Tokens } from "marked";
import { CodeBlock, MONO } from "./CodeBlock";
import { DocTable } from "./DocTable";
import { slug } from "./quickstart";

export const linkClass =
  "rounded-sm font-medium text-primary-ink underline underline-offset-2 hover:decoration-2";
export const headingClass = {
  2: "font-display text-headline-lg-mobile text-balance",
  3: "font-display text-[20px] leading-7 font-semibold text-balance",
  4: "mt-stack-sm font-display text-body-md font-semibold",
};

export function Code({ children }: { children: ReactNode }) {
  return (
    <code
      className={`rounded-sm bg-ink/6 px-1 py-0.5 text-[0.875em] [overflow-wrap:anywhere] ${MONO}`}
    >
      {children}
    </code>
  );
}

function safeHref(href: string): string {
  if (/^(?:https:\/\/|mailto:|\/(?!\/)|#)/.test(href)) return href;
  throw new Error(`The docs cannot link to ${href}`);
}

/**
 * Markdown as React elements, so that React escapes everything in it. It knows
 * the kinds of markdown the docs use, and stops the build at any other, HTML included.
 */
export function Markdown({ tokens, idPrefix = "code" }: { tokens: Token[]; idPrefix?: string }) {
  return tokens.map((token, i) => (
    <Fragment key={i}>{element(token, `${idPrefix}-${i + 1}`)}</Fragment>
  ));
}

/** A short text from the API description. */
export function MarkdownText({ children }: { children: string }) {
  return <Markdown tokens={lexer(children)} />;
}

function element(token: Token, id: string): ReactNode {
  const inner = ("tokens" in token && token.tokens) || [];
  const children = <Markdown tokens={inner} idPrefix={id} />;
  switch (token.type) {
    case "space":
      return null;
    case "paragraph":
      return <p className="max-w-prose">{children}</p>;
    case "text":
      return inner.length > 0 ? children : (token as Tokens.Text).text;
    case "escape":
      return (token as Tokens.Escape).text;
    case "strong":
      return <strong className="font-semibold">{children}</strong>;
    case "codespan":
      return <Code>{(token as Tokens.Codespan).text}</Code>;
    case "link":
      return (
        <a href={safeHref((token as Tokens.Link).href)} className={linkClass}>
          {children}
        </a>
      );
    case "heading": {
      const { depth, text } = token as Tokens.Heading;
      if (depth !== 3) throw new Error(`The quick start uses ## and ### only: ${text}`);
      return (
        <h3 id={slug(text)} className={`mt-stack-md ${headingClass[3]}`}>
          {children}
        </h3>
      );
    }
    case "blockquote":
      return <div className="max-w-prose rounded-lg bg-tint p-stack-md">{children}</div>;
    case "list": {
      const { ordered, items } = token as Tokens.List;
      const List = ordered ? "ol" : "ul";
      return (
        <List
          className={`flex max-w-prose flex-col gap-stack-sm pl-stack-lg marker:text-on-surface-variant ${
            ordered ? "list-decimal" : "list-disc"
          }`}
        >
          {items.map((item, i) => (
            <li key={i} className="pl-1">
              <Markdown tokens={item.tokens} idPrefix={`${id}-${i + 1}`} />
            </li>
          ))}
        </List>
      );
    }
    case "code": {
      const { lang = "", text } = token as Tokens.Code;
      const [language = "", ...title] = lang.split(" ");
      return <CodeBlock id={id} code={text} language={language} title={title.join(" ")} />;
    }
    case "table": {
      const { header, rows } = token as Tokens.Table;
      return (
        <DocTable
          head={header.map((cell) => cell.text)}
          rows={rows.map((row) =>
            row.map((cell) => <Markdown key={cell.text} tokens={cell.tokens} />),
          )}
        />
      );
    }
    default:
      throw new Error(`The docs cannot show markdown of type ${token.type}: ${token.raw}`);
  }
}
