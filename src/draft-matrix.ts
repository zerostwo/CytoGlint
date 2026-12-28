/** Compare the current editor text without discarding malformed, unsaved input.
 * Numeric formatting alone is not an edit; channel identity/order is.
 */
export function matrixDraftChanged(
  names:string[], cells:string[][], baseline:{names:string[];cells:string[][]}, csv:string|null=null,
):boolean {
  if(JSON.stringify(names)!==JSON.stringify(baseline.names))return true;
  const rows=csv===null?cells:csv.trim()===''?[]:csv.trim().split(/\n+/).map(row=>row.trim().split(/[,;\t ]+/));
  if(rows.length!==baseline.cells.length)return true;
  return rows.some((row,i)=>row.length!==baseline.cells[i].length||row.some((value,j)=>
    value.trim()===''||!Number.isFinite(Number(value))||Number(value)!==Number(baseline.cells[i][j])));
}
