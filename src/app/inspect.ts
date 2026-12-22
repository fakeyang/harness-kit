import type { StackAdapter, ProjectFacts } from '../core/types.ts';
import { adapterFor } from './adapters.ts';
import { detectProject } from '../core/project.ts';

export interface InspectResult {
  schemaVersion: 1;
  project: ProjectFacts;
  adapter: {
    id: string;
    stack: string;
    displayName: string;
  } | null;
}

export function inspectProject(root: string): InspectResult {
  const facts = detectProject(root);
  let adapter: StackAdapter | null = null;

  try {
    adapter = adapterFor(facts);
  } catch {
    adapter = null;
  }

  return {
    schemaVersion: 1,
    project: facts,
    adapter:
      adapter === null
        ? null
        : {
            id: adapter.id,
            stack: adapter.stack,
            displayName: adapter.displayName,
          },
  };
}
