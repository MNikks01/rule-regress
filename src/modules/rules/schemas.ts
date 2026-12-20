import { z } from "zod";
import { parsePhrase } from "./phrase.js";

const Phrase = z.string().superRefine((s, ctx) => {
  const parsed = parsePhrase(s);
  if (typeof parsed === "string") ctx.addIssue({ code: "custom", message: parsed });
});
const Phrases = z.array(Phrase).min(1).max(500);
export const FieldValue = z.union([z.string(), z.number(), z.boolean()]);
export type FieldValue = z.infer<typeof FieldValue>;

/** Exactly one of these keys. */
export interface Condition {
  mentions?: string[] | { phrases: string[]; except?: string[] | undefined } | undefined;
  field?: Record<string, FieldValue | FieldValue[]> | undefined;
  all?: Condition[] | undefined;
  any?: Condition[] | undefined;
  not?: Condition | undefined;
  sentence?: Condition | undefined;
  paragraph?: Condition | undefined;
}
const KEYS = ["mentions", "field", "all", "any", "not", "sentence", "paragraph"] as const;

export const Condition: z.ZodType<Condition> = z.lazy(() =>
  z
    .strictObject({
      mentions: z.union([Phrases, z.strictObject({ phrases: Phrases, except: Phrases.optional() })]).optional(),
      field: z.record(z.string(), z.union([FieldValue, z.array(FieldValue).min(1)])).optional(),
      all: z.array(Condition).min(1).optional(),
      any: z.array(Condition).min(1).optional(),
      not: Condition.optional(),
      sentence: Condition.optional(),
      paragraph: Condition.optional(),
    })
    .refine((c) => KEYS.filter((k) => c[k] !== undefined).length === 1, `needs exactly one of ${KEYS.join(", ")}`),
);

const Id = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "use lowercase words joined by hyphens");

const Rule = z
  .strictObject({
    says: z.string().min(1),
    source: z.strictObject({ cite: z.string().min(1), url: z.url({ protocol: /^https$/ }).optional() }).optional(),
    when: Condition.optional(),
    forbid: Condition.optional(),
    require: Condition.optional(),
  })
  .refine((r) => (r.forbid === undefined) !== (r.require === undefined), "needs either forbid or require");
export type Rule = z.infer<typeof Rule>;

export const RulesFile = z
  .strictObject({
    version: z.literal(1),
    /** The facts a document carries besides its text, and the values each may have. */
    fields: z.record(z.string(), z.array(FieldValue).min(1)).default({}),
    rules: z.record(Id, Rule).refine((r) => Object.keys(r).length > 0, "needs at least one rule"),
  })
  .superRefine((file, ctx) => {
    // A misspelled field or value would make a rule silently never apply.
    const walk = (c: Condition, path: (string | number)[]): void => {
      for (const [name, wanted] of Object.entries(c.field ?? {})) {
        const known = Object.hasOwn(file.fields, name) ? file.fields[name] : undefined;
        if (!known) ctx.addIssue({ code: "custom", path, message: `field ${name} is not listed under fields` });
        for (const v of known ? [wanted].flat() : [])
          if (!known?.includes(v)) ctx.addIssue({ code: "custom", path, message: `${name} can not be ${String(v)}; see fields` });
      }
      c.all?.forEach((x, i) => walk(x, [...path, "all", i]));
      c.any?.forEach((x, i) => walk(x, [...path, "any", i]));
      for (const key of ["not", "sentence", "paragraph"] as const) if (c[key]) walk(c[key], [...path, key]);
    };
    for (const [id, rule] of Object.entries(file.rules))
      for (const key of ["when", "forbid", "require"] as const) if (rule[key]) walk(rule[key], ["rules", id, key]);
  });
export type RulesFile = z.infer<typeof RulesFile>;
