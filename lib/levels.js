// Deterministic rules: the model supplies evidence, this file decides the level.
// The same evidence always gives the same level, whatever the model said.

export const AREAS = [
  { id: 1, key: 'conflict' },
  { id: 2, key: 'political' },
  { id: 3, key: 'materials' },
  { id: 4, key: 'labour' },
  { id: 5, key: 'data' },
  { id: 6, key: 'nature' },
];

export const LEVELS = ['high', 'concern', 'some', 'none_found', 'not_enough'];

const ADVERSE = new Set(['finding', 'proceeding', 'allegation']);

export function deriveLevel(evidence, searchesRun) {
  const adverse = evidence.filter((e) => ADVERSE.has(e.status));
  // High concern: an official finding (tier A) of harm that is still ongoing.
  // An allegation alone can never reach this level.
  if (adverse.some((e) => e.status === 'finding' && e.tier === 'A' && e.ongoing === true)) return 'high';
  // Concern: an official finding that is historical or limited, or a named
  // investigation with a published method (tier B).
  if (adverse.some((e) => (e.status === 'finding' && e.tier === 'A') || e.tier === 'B')) return 'concern';
  // Some concern: open proceedings, or adverse evidence from weaker sources.
  if (adverse.length > 0) return 'some';
  // Nothing adverse: only say "none found" if the area was actually searched.
  return searchesRun > 0 ? 'none_found' : 'not_enough';
}
