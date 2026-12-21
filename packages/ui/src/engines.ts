/** An engine to check flows against, and how it stands to the one in use today. */
export interface EngineChoice {
  version: number;
  note: string;
}

/** How an engine is named where it is picked. */
export const engineLabel = (e: EngineChoice) => `Engine ${e.version}, ${e.note}`;
