// Line diff for document versions (T-035, FR-11.5): longest common subsequence over lines. Above
// `MAX_CELLS` line pairs the diff is skipped (null), and the caller shows both contents side by side.

export interface DiffLine {
  op: "equal" | "insert" | "delete";
  text: string;
}

const MAX_CELLS = 4_000_000;

export function diffLines(from: string, to: string): DiffLine[] | null {
  const a = from.split("\n");
  const b = to.split("\n");
  // Trim the common head and tail first: most edits touch a small part of a document.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  if ((midA.length + 1) * (midB.length + 1) > MAX_CELLS) return null;

  // lcs[i][j] = length of the LCS of midA[i..] and midB[j..].
  const n = midA.length;
  const m = midB.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = lcs[i] as Uint32Array;
    const below = lcs[i + 1] as Uint32Array;
    for (let j = m - 1; j >= 0; j -= 1) {
      row[j] =
        midA[i] === midB[j]
          ? (below[j + 1] as number) + 1
          : Math.max(below[j] as number, row[j + 1] as number);
    }
  }

  const lines: DiffLine[] = a.slice(0, head).map((text) => ({ op: "equal", text }));
  const at = (x: number, y: number) => (lcs[x] as Uint32Array)[y] as number;
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const left = midA[i] as string;
    const right = midB[j] as string;
    if (left === right) {
      lines.push({ op: "equal", text: left });
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      lines.push({ op: "delete", text: left });
      i += 1;
    } else {
      lines.push({ op: "insert", text: right });
      j += 1;
    }
  }
  for (; i < n; i += 1) lines.push({ op: "delete", text: midA[i] as string });
  for (; j < m; j += 1) lines.push({ op: "insert", text: midB[j] as string });
  for (const text of a.slice(a.length - tail)) lines.push({ op: "equal", text });
  return lines;
}
