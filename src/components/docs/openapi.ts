import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

type Schema = {
  $ref?: string;
  type?: string | string[];
  format?: string;
  description?: string;
  enum?: string[];
  const?: string;
  default?: string | number;
  examples?: (string | number)[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  anyOf?: Schema[];
  allOf?: Schema[];
};
type Ref = { $ref?: string };
type Parameter = {
  name: string;
  in: "header" | "query" | "path";
  required?: boolean;
  description?: string;
  schema: Schema;
};
type Body = { content: { "application/json": { schema: Schema } } };
type Response = Partial<Body> & { description: string };
type Operation = {
  summary: string;
  description: string;
  parameters?: (Parameter & Ref)[];
  requestBody?: Body;
  responses: Record<string, Response & Ref>;
};
type Spec = {
  paths: Record<string, Record<string, Operation>>;
  webhooks: Record<string, { post: Operation }>;
  servers: { url: string }[];
  components: {
    schemas: Record<string, Schema>;
    securitySchemes: { apiKey: { description: string } };
  };
};

/** The name of an object of the API, each of which has its own table. */
type ObjectName = string;
export type Field = {
  name: string;
  type: { text: string; object?: ObjectName };
  required: boolean;
  description: string;
  facts: string[];
  example?: string;
};
export type Endpoint = {
  method: string;
  path: string;
  title: string;
  description: string;
  inputs: { title: string; fields: Field[] }[];
  answers: { status: string; description: string; object?: ObjectName }[];
};
export type WebhookEvent = { type: string; title: string; description: string; object: ObjectName };
export type Reference = {
  server: string;
  keys: string;
  endpoints: Endpoint[];
  events: WebhookEvent[];
  eventHeaders: Field[];
  eventAnswer: string;
  objects: { name: ObjectName; description: string; fields: Field[] }[];
};

const nameOf = (ref: string): string => ref.slice(ref.lastIndexOf("/") + 1);

export function parseReference(yaml: string): Reference {
  const spec = parse(yaml) as Spec;

  function resolve<T extends Ref>(value: T): T {
    if (!value.$ref) return value;
    const target = value.$ref
      .slice(2)
      .split("/")
      .reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], spec);
    if (!target) throw new Error(`openapi.yaml has no ${value.$ref}`);
    return target as T;
  }

  /** The object a schema stands for, if that object has a table of its own. */
  function objectOf(schema: Schema): ObjectName | undefined {
    const target = resolve(schema);
    if (target.allOf?.[0]) return objectOf(target.allOf[0]);
    return schema.$ref && target.properties ? nameOf(schema.$ref) : undefined;
  }

  function typeOf(schema: Schema): Field["type"] {
    const target = resolve(schema);
    const orNull = [target.type].flat().includes("null") ? " or null" : "";
    const object = objectOf(schema);
    if (object) return { text: orNull, object };
    if (target.items) return { text: "list of ", object: objectOf(target.items) };
    if (target.anyOf) {
      const some = target.anyOf.filter((s) => s.type !== "null").map((s) => typeOf(s).text);
      return { text: some.join(" or ") + (some.length < target.anyOf.length ? " or null" : "") };
    }
    if (target.const) return { text: "string" };
    const words = [target.type ?? []].flat().filter((t) => t !== "null");
    const format = target.format === "date-time" ? " (date and time)" : "";
    return { text: words.join(" or ") + format + (orNull || (words.length ? "" : "any")) };
  }

  function factsOf(s: Schema, description: string): string[] {
    const missing = (s.enum ?? []).filter((v) => !description.includes(v));
    return [
      s.const !== undefined && `Always \`${s.const}\`.`,
      missing.length > 0 && `One of ${s.enum!.map((v) => `\`${v}\``).join(", ")}.`,
      s.maxLength !== undefined && `${s.minLength ?? 0} to ${s.maxLength} characters.`,
      s.maximum !== undefined && `${s.minimum ?? 0} to ${s.maximum}.`,
      s.default !== undefined && `${s.default} if you leave it out.`,
    ].filter((fact) => fact !== false);
  }

  function field(name: string, schema: Schema, required: boolean, about?: string): Field {
    const target = resolve(schema);
    const parts = [target, ...(target.anyOf ?? []).map(resolve)];
    const description =
      about ?? parts.flatMap((s) => (s.description ? [s.description.trim()] : [])).join("\n\n");
    const example = target.examples?.[0];
    return {
      name,
      type: typeOf(schema),
      required,
      description,
      facts: factsOf(target, description),
      example: example === undefined ? undefined : String(example),
    };
  }

  /** The fields of an object. One written inside another is listed as `outer.inner`. */
  function fieldsOf(schema: Schema, prefix = ""): Field[] {
    return Object.entries(schema.properties ?? {}).flatMap(([key, value]) => {
      const name = prefix + key;
      if (value.properties) return fieldsOf(value, `${name}.`);
      return [field(name, value, schema.required?.includes(key) ?? false)];
    });
  }

  const parameterField = (p: Parameter): Field =>
    field(p.name, p.schema, p.required ?? false, p.description);

  function endpoint(method: string, path: string, op: Operation): Endpoint {
    const parameters = (op.parameters ?? []).map(resolve);
    const inputs = (
      [
        ["Headers", "header"],
        ["Path", "path"],
        ["Query", "query"],
      ] as const
    ).map(([title, where]): Endpoint["inputs"][number] => ({
      title,
      fields: parameters.filter((p) => p.in === where).map(parameterField),
    }));
    if (op.requestBody) {
      const { schema } = op.requestBody.content["application/json"];
      inputs.push({ title: "Body", fields: fieldsOf(resolve(schema)) });
    }
    return {
      method: method.toUpperCase(),
      path,
      title: op.summary,
      description: op.description,
      inputs: inputs.filter((i) => i.fields.length > 0),
      answers: Object.entries(op.responses).map(([status, raw]) => {
        const { description, content } = resolve(raw);
        const schema = content?.["application/json"].schema;
        return { status, description, object: schema && objectOf(schema) };
      }),
    };
  }

  const endpoints = Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => endpoint(method, path, op)),
  );
  const hooks = Object.entries(spec.webhooks).map(([type, { post }]) => ({ type, post }));
  const events = hooks.map(({ type, post }) => ({
    type,
    title: post.summary,
    description: post.description,
    object: objectOf(post.requestBody!.content["application/json"].schema)!,
  }));

  /** Every object that an answer or an event leads to, each after the one that names it. */
  const objects = new Map<ObjectName, Reference["objects"][number]>();
  function add(name: ObjectName | undefined): void {
    if (!name || objects.has(name)) return;
    const schema = spec.components.schemas[name]!;
    const fields = fieldsOf(schema);
    objects.set(name, { name, description: schema.description ?? "", fields });
    for (const f of fields) add(f.type.object);
  }
  const answers = endpoints.flatMap((e) => e.answers);
  for (const { object } of answers.filter((a) => a.status < "400")) add(object);
  for (const { object } of events) add(object);
  for (const { object } of answers) add(object);

  const { parameters = [], responses } = hooks[0]!.post;
  return {
    server: spec.servers[0]!.url,
    keys: spec.components.securitySchemes.apiKey.description,
    endpoints,
    events,
    eventHeaders: parameters.map(resolve).map(parameterField),
    eventAnswer: resolve(responses["2XX"]!).description,
    objects: [...objects.values()],
  };
}

export const readReference = (): Reference =>
  parseReference(readFileSync(join(process.cwd(), "public/openapi.yaml"), "utf8"));
