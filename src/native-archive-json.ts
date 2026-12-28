/** Saved native snapshots distinguish IEEE negative zero. Standard JSON.stringify
 * erases that evidence. This archive-only transport accepts finite plain JSON only. */
export function nativeArchiveJson(value:unknown):string {
 const ancestors=new Set<object>();
 const encode=(item:unknown):string=>{
  if(item===null)return 'null';
  if(typeof item==='number'){
   if(!Number.isFinite(item))throw Error('Native archive JSON requires finite numbers');
   return Object.is(item,-0)?'-0.0':JSON.stringify(item);
  }
  if(typeof item==='string'||typeof item==='boolean')return JSON.stringify(item);
  if(typeof item!=='object')throw Error('Native archive JSON requires plain JSON values');
  if(ancestors.has(item))throw Error('Native archive JSON cannot contain cycles');
  if(!Array.isArray(item)&&Object.getPrototypeOf(item)!==Object.prototype&&Object.getPrototypeOf(item)!==null)throw Error('Native archive JSON requires plain JSON values');
  ancestors.add(item);
  try{
   if(Array.isArray(item))return '['+Array.from(item,encode).join(',')+']';
   return '{'+Object.entries(item).map(([key,child])=>JSON.stringify(key)+':'+encode(child)).join(',')+'}';
  }finally{ancestors.delete(item);}
 };
 return encode(value);
}
export const nativeArchiveNumber=(value:number):string=>Object.is(value,-0)?'-0':String(value);
