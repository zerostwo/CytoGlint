import type {SpectralDraftOperation} from './types';
/** Replacing adjacent matrix overlays on identical axes preserves operation order. */
export function appendSpectralOperation(operations:SpectralDraftOperation[],operation:SpectralDraftOperation):SpectralDraftOperation[] {
 const previous=operations.at(-1);
 if(previous?.kind==='residual'&&operation.kind==='residual'&&JSON.stringify(previous.source_names)===JSON.stringify(operation.source_names))return [...operations.slice(0,-1),operation];
 return [...operations,operation];
}
