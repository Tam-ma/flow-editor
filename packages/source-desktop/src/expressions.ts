import type { Issue } from "@flow-editor/core";

/** Fields that hold a condition, by step kind. */
const EXPRESSION_FIELDS = { branch: "cases[].when", loop: "until" } as const;

/** `steps.<id>` names a step's output or outcome inside a condition. */
const STEP_REF = /\bsteps\.([a-z][a-z0-9_-]*)/g;

/** The step ids a condition names. */
export function stepRefs(expression: string): string[] {
  return [...expression.matchAll(STEP_REF)].map((m) => m[1] as string);
}

/** Rewrites `steps.<from>` to `steps.<to>` in a condition. */
export function renameInExpression(expression: string, from: string, to: string): string {
  return expression.replace(STEP_REF, (all, id: string) => (id === from ? `steps.${to}` : all));
}

/** Every condition in a step, with its JSON pointer relative to the step. */
export function conditions(stage: Record<string, unknown>): { at: string; text: string }[] {
  const found: { at: string; text: string }[] = [];
  if (stage.kind === "branch" && Array.isArray(stage.cases)) {
    stage.cases.forEach((c, i) => {
      const when = (c as Record<string, unknown> | null)?.when;
      if (typeof when === "string") found.push({ at: `/cases/${i}/when`, text: when });
    });
  }
  if (stage.kind === "loop" && typeof stage.until === "string") {
    found.push({ at: "/until", text: stage.until });
  }
  return found;
}

/** Each `steps.<id>` in a condition names a step of the flow. */
export function checkExpressionRefs(stages: unknown[], ids: ReadonlySet<string>): Issue[] {
  const issues: Issue[] = [];
  stages.forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    for (const c of conditions(raw as Record<string, unknown>)) {
      for (const ref of stepRefs(c.text)) {
        if (ids.has(ref)) continue;
        issues.push({
          code: "unknown-target",
          severity: "error",
          message: `the condition "${c.text}" names step ${ref}, which is not a step`,
          pointer: `/stages/${i}${c.at}`,
        });
      }
    }
  });
  return issues;
}

export { EXPRESSION_FIELDS };
