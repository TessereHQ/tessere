// What a name that was written wrong was probably meant to be, for the
// fixes the DSL suggests (DSL-015, DSL-100).

// The edits that turn one name into another: a letter inserted, left out or
// changed, or two neighbours swapped (the optimal string alignment distance).
function editDistance(a: string, b: string): number {
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      const row = rows[i] ?? [];
      const above = rows[i - 1] ?? [];
      let distance = Math.min((above[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (above[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a.charAt(i - 1) === b.charAt(j - 2) && a.charAt(i - 2) === b.charAt(j - 1)) {
        distance = Math.min(distance, (rows[i - 2]?.[j - 2] ?? 0) + 1);
      }
      row[j] = distance;
    }
  }
  return rows[a.length]?.[b.length] ?? 0;
}

/**
 * The candidate a name that was written wrong was probably meant to be: one
 * that differs from it only in case, or else in the fewest edits, at most a
 * third of its letters. Undefined if none is that close, or if two are
 * equally close.
 */
export function closest(written: string, candidates: Iterable<string>): string | undefined {
  const lower = written.toLowerCase();
  let best: string | undefined;
  let fewest = Infinity;
  let tied = false;
  for (const candidate of new Set(candidates)) {
    if (candidate === written) {
      continue;
    }
    const other = candidate.toLowerCase();
    const distance = other === lower ? 0 : editDistance(lower, other);
    if (distance < fewest) {
      best = candidate;
      fewest = distance;
      tied = false;
    } else if (distance === fewest) {
      tied = true;
    }
  }
  return best !== undefined && !tied && fewest <= Math.max(1, Math.floor(written.length / 3)) ? best : undefined;
}
