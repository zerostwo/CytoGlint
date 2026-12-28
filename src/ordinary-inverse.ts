// The engine stores ratios A[target][source] and solves A x = y in column
// vectors. For a row-vector table the inverse operator is (A^-1)^T, not the
// inverse of rounded percentages, a detector projection or a visible subset.
export type CompensationInverse =
  | { ok: true; rows: number[][]; condition: number }
  | { ok: false; reason: 'invalid' | 'unstable' | 'size' };

export const INVERSE_CHANNEL_LIMIT = 256;
export const INVERSE_CONDITION_LIMIT = 1e6;

function infinityNorm(matrix: number[][]) {
  let largest = 0;
  for (const row of matrix) {
    let sum = 0;
    for (const v of row) sum += Math.abs(v);
    largest = Math.max(largest, sum);
  }
  return largest;
}

/** Read-only diagnostic. The engine remains the authority for applying drafts. */
export function compensationInverse(matrix: number[][] | null): CompensationInverse {
  if (!matrix?.length) return {ok:false, reason:'invalid'};
  const n = matrix.length;
  // Bound synchronous work and DOM size when opening an imported matrix.
  if (n > INVERSE_CHANNEL_LIMIT) return {ok:false, reason:'size'};
  if (matrix.some(row => row.length !== n || !row.every(Number.isFinite))) {
    return {ok:false, reason:'invalid'};
  }
  const unstable = {ok:false, reason:'unstable'} as const;
  const norm = infinityNorm(matrix);
  if (!Number.isFinite(norm) || norm === 0) return unstable;
  const work = matrix.map((row, i) => row.concat(row.map((_, j) => Number(i === j))));
  // Gauss-Jordan with partial pivoting. Do not substitute a pseudo-inverse.
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k+1; i < n; i++) {
      if (Math.abs(work[i][k]) > Math.abs(work[p][k])) p = i;
    }
    const pivot = work[p][k];
    if (!Number.isFinite(pivot) || Math.abs(pivot) <= Number.EPSILON*n*norm) return unstable;
    [work[k],work[p]] = [work[p],work[k]];
    for (let j = k; j < 2*n; j++) work[k][j] /= pivot;
    for (let i = 0; i < n; i++) {
      if (i === k) continue;
      const factor = work[i][k];
      if (!factor) continue;
      for (let j = k; j < 2*n; j++) work[i][j] -= factor*work[k][j];
    }
  }
  const inverse = work.map(row => row.slice(n));
  const condition = norm*infinityNorm(inverse);
  if (!Number.isFinite(condition) || condition >= INVERSE_CONDITION_LIMIT) return unstable;
  const rows = inverse.map((_, i) => inverse.map(row => row[i]));
  // Validate the actual row-oriented product against the unrounded source.
  const tolerance = 64*Number.EPSILON*n*condition;
  for (let i = 0; i < n; i++) {
    let error = 0;
    for (let j = 0; j < n; j++) {
      if (!Number.isFinite(rows[i][j]*100)) return unstable;
      let sum = 0;
      for (let k = 0; k < n; k++) sum += matrix[i][k]*rows[j][k];
      error += Math.abs(sum-Number(i===j));
    }
    if (!Number.isFinite(error) || error > tolerance) return unstable;
  }
  return {ok:true, rows, condition};
}

export function inverseTable(
  labels: string[], rows: number[][], percent: boolean, delimiter: ',' | '\t',
) {
  return coefficientTable(labels, rows, percent, delimiter, 'Measured -> Corrected');
}

export function coefficientTable(
  labels: string[], rows: number[][], percent: boolean, delimiter: ',' | '\t',
  direction: 'Measured -> Corrected' | 'Source -> Receiver',
) {
  // Quoting alone does not stop spreadsheet evaluation of untrusted labels.
  const label = (name:string) => {
    const text = name.replace(/[\r\n\t]+/g,' ');
    const safe = /^\s*[=+@-]/.test(text) ? "'"+text : text;
    return /["]/.test(safe) || safe.includes(delimiter) ? '"'+safe.replaceAll('"','""')+'"' : safe;
  };
  const names = labels.map(label);
  const header = direction+' '+(percent ? '(%)' : '(x1)');
  const lines = [[header,...names].join(delimiter)];
  rows.forEach((row,i) => lines.push([names[i], ...row.map(v=>String(percent?v*100:v))].join(delimiter)));
  return lines.join('\r\n');
}
