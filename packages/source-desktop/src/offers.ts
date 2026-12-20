/**
 * What of a definition this checkout offers. Format 2 comes to Desktop in waves, so a catalog of
 * format 2 may have only some of it: each kind of step, and each field the engine acts on, is
 * offered by its own feature in the catalog's engine table.
 */
import {
  type ActionCatalog,
  fieldTitle,
  type Issue,
  joinPointer,
  type NodeKind,
} from "@flow-editor/core";
import { type DesktopDoc, V2_FIELDS } from "./index.ts";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;

/** Why nothing of format 2 can be used, when the open checkout does not offer it. */
export const NO_FORMAT_2 = "it needs flow format 2, and this Desktop checkout offers only format 1";
const NO_FEATURE = "the engine of this Desktop checkout does not list it";
const NOT_IN_FORMAT = "the flow format of this Desktop checkout does not have it";

/** Flow-level fields only format 2 has. */
export const V2_FLOW_FIELDS = ["params", "limits", "changelog"] as const;
/** Fields that are only for people to read: the engine has no feature for them, so the format says. */
const READ_ONLY = new Map([
  ["title", "stage_id"],
  ["changelog", "stages"],
]);
/** Kinds Desktop has no plan for: its own format has to have them too. */
const UNPLANNED: readonly NodeKind[] = ["parallel", "join"];

export interface Offers {
  format2: boolean;
  /** Why a kind of step cannot be used here, or undefined when it can. */
  kindOff(kind: NodeKind): string | undefined;
  /** Why a field of a step or of the flow that only format 2 has cannot be used here. */
  fieldOff(field: string): string | undefined;
  /** The ids of the workflows built into Tamma, which no flow can have. */
  builtIn: readonly string[];
}

/** Everything, for the bundled copies on their own. */
export const ALL_OFFERED: Offers = {
  format2: true,
  kindOff: () => undefined,
  fieldOff: () => undefined,
  builtIn: [],
};

/** Whether `test` holds for any object in a schema. */
const some = (schema: unknown, test: (o: Json) => boolean): boolean =>
  Array.isArray(schema)
    ? schema.some((x) => some(x, test))
    : obj(schema) !== undefined &&
      (test(schema as Json) || Object.values(schema as Json).some((x) => some(x, test)));

/** Whether a schema has an object with both fields. */
const hasField = (schema: object, beside: string, field: string) =>
  some(schema, ({ properties }) => {
    const p = obj(properties);
    return p !== undefined && Object.hasOwn(p, beside) && Object.hasOwn(p, field);
  });
const hasKind = (schema: object, kind: string) =>
  some(schema, (o) => o.const === kind || (Array.isArray(o.enum) && o.enum.includes(kind)));

/**
 * What a checkout offers. `schema` is its own schema of format 2, or undefined when the editor's
 * copy stands in for it: what only that copy has is not offered.
 */
export function offersOf(
  catalog: ActionCatalog,
  format2: boolean,
  schema: object | undefined,
): Offers {
  const features = catalog.engine?.features ?? {};
  const lists = (feature: string) => Object.hasOwn(features, feature);
  return {
    format2,
    kindOff(kind) {
      if (kind === "action") return undefined;
      if (!format2) return NO_FORMAT_2;
      if (!lists(`kind:${kind}`)) return NO_FEATURE;
      const has = !UNPLANNED.includes(kind) || (schema !== undefined && hasKind(schema, kind));
      return has ? undefined : NOT_IN_FORMAT;
    },
    fieldOff(field) {
      if (!format2) return NO_FORMAT_2;
      const beside = READ_ONLY.get(field);
      if (beside === undefined) return lists(`field:${field}`) ? undefined : NO_FEATURE;
      return schema !== undefined && hasField(schema, beside, field) ? undefined : NOT_IN_FORMAT;
    },
    builtIn: catalog.built_in ?? [],
  };
}

interface Use {
  what: string;
  why: string;
  kind: boolean;
  pointer: string;
  step?: string;
}

/** Each place where a definition uses what is not offered. */
function unoffered(doc: DesktopDoc, offers: Offers): Use[] {
  const out: Use[] = [];
  const steps: unknown[] = Array.isArray(doc.stages) ? doc.stages : [];
  steps.forEach((raw, i) => {
    const s = obj(raw);
    if (!s) return;
    const at = joinPointer("/stages", i);
    const step = typeof s.stage_id === "string" ? s.stage_id : `#${i + 1}`;
    // A kind that is no text is the schema's to report.
    const kind = typeof s.kind === "string" ? s.kind : undefined;
    const why = kind === undefined ? undefined : offers.kindOff(kind as NodeKind);
    if (why) out.push({ what: `a ${kind} step`, why, kind: true, pointer: at, step });
    for (const field of V2_FIELDS) {
      const off = field in s ? offers.fieldOff(field) : undefined;
      if (off) {
        out.push({
          what: `the field ${fieldTitle(field)}`,
          why: off,
          kind: false,
          pointer: joinPointer(at, field),
          step,
        });
      }
    }
  });
  for (const field of V2_FLOW_FIELDS) {
    const off = field in doc ? offers.fieldOff(field) : undefined;
    if (off)
      out.push({
        what: `the field ${fieldTitle(field)}`,
        why: off,
        kind: false,
        pointer: joinPointer("", field),
      });
  }
  return out;
}

/**
 * Refuses an edit that would use what is not offered in one more place. What is there already can
 * be changed, or go.
 */
export function held(before: DesktopDoc, after: DesktopDoc, offers: Offers): DesktopDoc {
  if (!offers.format2 && after.format === 2 && before.format !== 2) {
    throw new Error(`this cannot be used: ${NO_FORMAT_2}`);
  }
  const was = unoffered(before, offers);
  const now = unoffered(after, offers);
  const count = (uses: Use[], what: string) => uses.filter((u) => u.what === what).length;
  const more = now.find((u) => count(now, u.what) > count(was, u.what));
  if (more) throw new Error(`${more.what} cannot be used: ${more.why}`);
  return after;
}

/**
 * The fields a flow of format 2 uses that are not offered. Desktop's own schema refuses the ones
 * its format does not have, so this says only that the engine cannot be judged. A kind of step the
 * engine does not list is refused with every other source's.
 */
export function fieldIssues(doc: DesktopDoc, offers: Offers): Issue[] {
  if (doc.format !== 2 || !offers.format2) return [];
  return unoffered(doc, offers)
    .filter((u) => !u.kind)
    .map((u) => ({
      code: "format",
      severity: "warning",
      message: `${u.step === undefined ? "the flow" : `step ${u.step}`} uses ${u.what}, but ${u.why}: \`tamma flow check\` in that checkout decides`,
      pointer: u.pointer,
      ...(u.step === undefined ? {} : { nodeId: u.step }),
    }));
}
