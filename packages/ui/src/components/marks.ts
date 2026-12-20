/** What may be drawn on a graph over the flow itself, such as the changes between two versions. */
import type { FlowEdge } from "@flow-editor/core";

export interface StepMark {
  /** Names its look. */
  state: string;
  /** Says it where there is no room for the word. */
  sign: string;
  word: string;
}

export interface RouteMark {
  text: string;
  color: string;
  width: number;
  /** The dashes of its line; whole when left out. */
  dash?: string;
  /** Nothing is to be said of it, so it stands back. */
  quiet?: boolean;
}

export interface GraphMarks {
  step(id: string): StepMark | undefined;
  route(edge: FlowEdge): RouteMark | undefined;
}

/** The words on a route; none for a plain "next". */
export const routeText = (e: FlowEdge): string =>
  e.kind === "next"
    ? ""
    : e.kind === "case"
      ? (e.label ?? "case")
      : e.kind === "on"
        ? (e.label ?? "")
        : e.kind === "timeout"
          ? "on timeout"
          : e.kind;
