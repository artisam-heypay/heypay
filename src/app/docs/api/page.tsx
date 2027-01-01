import type { Metadata } from "next";
import Link from "next/link";
import { DocsBehaviour } from "@/components/docs/DocsBehaviour";
import { Markdown } from "@/components/docs/Markdown";
import { readReference } from "@/components/docs/openapi";
import { readQuickstart } from "@/components/docs/quickstart";
import {
  REFERENCE,
  referenceContents,
  ReferenceSections,
  Section,
} from "@/components/docs/Reference";
import { BrandLockup, Icon } from "@/components/ui";

// The two files this page is made from exist only while the app is built. Next.js
// renders app/not-found.tsx along with every page, and that one reads cookies, so
// without this the page would be made again on the server, where it cannot be.
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Connect your website",
  description:
    "Collect peso payments on your own website with the HeyPay API: create a checkout, send your customer to pay, and check the signed webhook.",
};

type Entry = { id: string; title: string };

function Contents({ groups }: { groups: { title: string; entries: Entry[] }[] }) {
  return groups.map(({ title, entries }) => (
    <div key={title}>
      <p className="px-stack-sm pb-1 font-display text-body-sm font-semibold">{title}</p>
      <ul className="flex flex-col">
        {entries.map(({ id, title }) => (
          <li key={id}>
            <a
              href={`#${id}`}
              className="flex items-center rounded-lg px-stack-sm py-1.5 text-body-sm text-on-surface-variant hover:text-ink hover:underline aria-[current]:bg-tint aria-[current]:font-semibold aria-[current]:text-ink max-lg:min-h-11"
            >
              {title}
            </a>
          </li>
        ))}
      </ul>
    </div>
  ));
}

export default function ApiDocsPage() {
  const guide = readQuickstart();
  const reference = readReference();
  const groups = [
    { title: "Quick start", entries: guide.sections },
    {
      title: REFERENCE.title,
      entries: [{ ...REFERENCE, title: "Address and key" }, ...referenceContents(reference)],
    },
  ];

  return (
    <div className="min-h-dvh bg-surface-container-lowest text-ink">
      <a
        href="#main"
        className="sr-only z-20 rounded-lg bg-ink text-on-ink focus:not-sr-only focus:fixed focus:px-stack-md focus:py-stack-sm focus:top-stack-sm focus:left-stack-sm"
      >
        Skip to the guide
      </a>
      <header className="border-b border-outline-variant">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-margin-mobile lg:px-margin-desktop">
          <Link href="/" prefetch={false} className="inline-flex min-h-11 items-center rounded-lg">
            <BrandLockup />
          </Link>
          <a
            href="/merchant/settings"
            className="inline-flex min-h-11 items-center rounded-lg text-body-md font-semibold text-primary-ink hover:underline"
          >
            Shop settings
          </a>
        </div>
      </header>

      <details
        data-doc-contents
        className="group sticky top-0 z-10 border-b border-outline-variant bg-surface-container-lowest lg:hidden"
      >
        <summary className="flex min-h-12 cursor-pointer items-center gap-stack-sm px-margin-mobile text-body-md font-semibold text-primary-ink -outline-offset-3">
          <Icon
            name="chevron_right"
            className="text-xl transition-transform group-open:rotate-90"
          />
          Contents
        </summary>
        <nav
          aria-label="Contents"
          className="absolute inset-x-0 top-full flex max-h-[70dvh] flex-col gap-stack-md overflow-y-auto overscroll-contain border-b border-outline-variant bg-surface-container-lowest px-3 py-stack-md"
        >
          <Contents groups={groups} />
        </nav>
      </details>

      <div className="mx-auto grid max-w-6xl gap-14 px-margin-mobile lg:grid-cols-[14rem_minmax(0,1fr)] lg:px-margin-desktop">
        <nav
          aria-label="Contents"
          data-doc-contents
          className="sticky top-0 hidden max-h-dvh flex-col gap-stack-md self-start overflow-y-auto py-stack-lg lg:flex"
        >
          <Contents groups={groups} />
        </nav>
        <main
          id="main"
          tabIndex={-1}
          className="min-w-0 pt-stack-lg pb-14 outline-none lg:pt-margin-desktop"
        >
          <div className="flex flex-col gap-stack-md pb-14 text-body-md">
            <h1 className="font-display text-headline-lg-mobile text-balance lg:text-headline-lg">
              {guide.title}
            </h1>
            <Markdown tokens={guide.intro} />
          </div>
          {guide.sections.map(({ id, title, tokens }) => (
            <Section key={id} id={id} title={title} level={2}>
              <Markdown tokens={tokens} idPrefix={id} />
            </Section>
          ))}
          <ReferenceSections reference={reference} />
        </main>
      </div>
      <DocsBehaviour />
    </div>
  );
}
