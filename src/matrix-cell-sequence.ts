export interface MatrixCellFailure {source:number;target:number;percent:number;reason:string}
export interface MatrixCellSequence {failures:MatrixCellFailure[];attempted:number;applied:number}

/** Acknowledgement gates draft publication, not a second scientific operation. */
export class MatrixCellAcknowledgement {
 private generation=0;
 private waiting:((accepted:boolean)=>void)|null=null;
 private publish:(result:MatrixCellSequence|null,open:boolean)=>void;
 constructor(publish:(result:MatrixCellSequence|null,open:boolean)=>void){this.publish=publish;}
 get pending(){return this.waiting!==null;}
 clear(notify=true){this.generation++;const waiting=this.waiting;this.waiting=null;waiting?.(false);if(notify)this.publish(null,false);}
 report(result:MatrixCellSequence){this.clear(false);this.publish(result.failures.length?result:null,false);}
 acknowledge(){const waiting=this.waiting;this.waiting=null;waiting?.(true);}
 async review<T extends MatrixCellSequence>(request:Promise<T>):Promise<T>{
  const generation=this.generation;
  const result=await request;
  if(generation!==this.generation)throw Error('Matrix cell acknowledgement cancelled');
  if(result.failures.length){
   const accepted=await new Promise<boolean>(resolve=>{this.waiting=resolve;this.publish(result,true);});
   if(!accepted||generation!==this.generation)throw Error('Matrix cell acknowledgement cancelled');
   this.publish(result,false);
  }
  return result;
 }
}
