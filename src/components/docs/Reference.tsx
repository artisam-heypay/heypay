import type { ReactNode } from "react";
import { MONO } from "./CodeBlock";
import { DocTable } from "./DocTable";
import { Code, headingClass, linkClass, MarkdownText } from "./Markdown";
import type { Endpoint, Field, Reference } from "./openapi";
import { slug } from "./quickstart";

const objectId = (name: string) => `object-${slug(name)}`;

const endpointId = (e: Endpoint) => `api-${slug(e.title)}`;

const ObjectLink = ({ name }: { name: string }) => (
  <a href={`#${objectId(name)}`} className={linkClass}>
    {name}
  </a>
);

function FieldTable({
  label,
  fields,
  sent = false,
}: {
  label: string;
  fields: Field[];
  /** The reader fills these in, so it matters which ones they may leave out. */
  sent?: boolean;
}) {
  return (
    <DocTable
      label={label}
      head={["Name", "Type", "Description"]}
      widths={["w-1/4", "w-1/4"]}
      rows={fields.map((f) => [
        <Code key="name">{f.name}</Code>,
        <span key="type" className="text-on-surface-variant">
          {f.type.object ? (
            f.type.text.startsWith(" ") ? (
              <>
                <ObjectLink name={f.type.object} />
                {f.type.text}
              </>
            ) : (
              <>
                {f.type.text}
                <ObjectLink name={f.type.object} />
              </>
            )
          ) : (
            f.type.text
          )}
          {sent && (f.required ? ", required" : ", optional")}
        </span>,
        (f.description || f.facts.length > 0 || f.example !== undefined) && (
          <div key="about" className="flex max-w-prose flex-col gap-1">
            <MarkdownText>{f.description}</MarkdownText>
            {f.facts.length > 0 && <MarkdownText>{f.facts.join(" ")}</MarkdownText>}
            {f.example !== undefined && (
              <p className="text-on-surface-variant">
                Example: <Code>{f.example}</Code>
              </p>
            )}
          </div>
        ),
      ])}
    />
  );
}

/** Every part starts where the one before it ends, which is what the contents list follows. */
export function Section({
  id,
  title,
  level,
  children,
}: {
  id: string;
  title: string;
  level: 2 | 3;
  children: ReactNode;
}) {
  const Heading = `h${level}` as const;
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      data-doc-section
      className="flex flex-col gap-stack-md pb-14 outline-none"
    >
      <Heading id={`${id}-title`} className={level === 2 ? headingClass[2] : headingClass[3]}>
        {title}
      </Heading>
      {children}
    </section>
  );
}

function EndpointSection({ endpoint: e }: { endpoint: Endpoint }) {
  return (
    <Section id={endpointId(e)} title={e.title} level={3}>
      <p className={`text-body-sm [overflow-wrap:anywhere] ${MONO}`}>
        <strong className="font-semibold">{e.method}</strong> {e.path}
      </p>
      <MarkdownText>{e.description}</MarkdownText>
      {e.inputs.map(({ title, fields }) => (
        <div key={title} className="flex flex-col gap-stack-sm">
          <h4 className={headingClass[4]}>{title}</h4>
          <FieldTable label={`${title}: ${e.title}`} fields={fields} sent />
        </div>
      ))}
      <div className="flex flex-col gap-stack-sm">
        <h4 className={headingClass[4]}>Answers</h4>
        <DocTable
          label={`Answers: ${e.title}`}
          head={["Status", "Meaning", "Body"]}
          widths={["w-1/8", "", "w-1/5"]}
          rows={e.answers.map((a) => [
            <Code key="status">{a.status}</Code>,
            <MarkdownText key="meaning">{a.description}</MarkdownText>,
            a.object && <ObjectLink key="body" name={a.object} />,
          ])}
        />
      </div>
    </Section>
  );
}

const EVENTS = { id: "webhook-events", title: "Webhook events" };
const OBJECTS = { id: "objects", title: "Objects" };
const ERRORS = { id: objectId("Error"), title: "Errors" };
export const REFERENCE = { id: "reference", title: "API reference" };

export const referenceContents = (r: Reference) => [
  ...r.endpoints.map((e) => ({ id: endpointId(e), title: e.title })),
  EVENTS,
  OBJECTS,
  ERRORS,
];

export function ReferenceSections({ reference: r }: { reference: Reference }) {
  const error = r.objects.find((o) => o.name === "Error")!;
  return (
    <>
      <Section {...REFERENCE} level={2}>
        <p>
          Every address starts with <Code>{r.server}</Code>. Send your key in each request as{" "}
          <Code>Authorization: Bearer YOUR_KEY</Code>.
        </p>
        <MarkdownText>{r.keys}</MarkdownText>
        <p>
          This reference comes from the{" "}
          <a href="/openapi.yaml" className={linkClass}>
            OpenAPI 3.1 file
          </a>
          , which you can load into your own tools.
        </p>
      </Section>

      {r.endpoints.map((e) => (
        <EndpointSection key={endpointId(e)} endpoint={e} />
      ))}

      <Section {...EVENTS} level={3}>
        <p>
          HeyPay sends each event to your server as a <Code>POST</Code> request.
        </p>
        <DocTable
          label={EVENTS.title}
          head={["Event", "Meaning", "Body"]}
          widths={["w-1/4", "", "w-1/5"]}
          rows={r.events.map((e) => [
            <Code key="event">{e.type}</Code>,
            <div key="meaning" className="flex max-w-prose flex-col gap-1">
              <p>{e.title}.</p>
              <MarkdownText>{e.description}</MarkdownText>
            </div>,
            <ObjectLink key="body" name={e.object} />,
          ])}
        />
        <div className="flex flex-col gap-stack-sm">
          <h4 className={headingClass[4]}>Headers</h4>
          <FieldTable label="Webhook headers" fields={r.eventHeaders} />
        </div>
        <div className="flex flex-col gap-stack-sm">
          <h4 className={headingClass[4]}>Your answer</h4>
          <MarkdownText>{r.eventAnswer}</MarkdownText>
        </div>
      </Section>

      <Section {...OBJECTS} level={3}>
        <p>These are the objects that answers and events contain.</p>
        {r.objects
          .filter((o) => o !== error)
          .map((o) => (
            <div key={o.name} className="flex flex-col gap-stack-sm">
              <h4 id={objectId(o.name)} className={headingClass[4]}>
                {o.name}
              </h4>
              <MarkdownText>{o.description}</MarkdownText>
              <FieldTable label={o.name} fields={o.fields} />
            </div>
          ))}
      </Section>

      <Section {...ERRORS} level={3}>
        <p>An answer with a status of 400 or more has this body.</p>
        <FieldTable label={ERRORS.title} fields={error.fields} />
      </Section>
    </>
  );
}
