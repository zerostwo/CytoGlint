
#[path="crates/flow-core/src/nrbf.rs"] mod nrbf;
use std::io::Read;
use nrbf::{Primitive::*, Value};

fn hex(s: &str) {
    for b in s.bytes() { print!("{b:02x}"); }
}
fn value(v: &Value) {
    match v {
        Value::Null => println!("N"),
        Value::Reference(id) => println!("R{id}"),
        Value::String(s) => { print!("S"); hex(s); println!(); }
        Value::Primitive(p) => match p {
            Boolean(b) => println!("B{}", u8::from(*b)),
            Char(c) => { print!("S"); hex(&c.to_string()); println!(); }
            Decimal(s) => { print!("S"); hex(s); println!(); }
            Single(x) => println!("F{:?}", f64::from(*x)),
            Double(x) => println!("F{x:?}"),
            Byte(x) => println!("I{x}"),
            SByte(x) => println!("I{x}"),
            Int16(x) => println!("I{x}"),
            Int32(x) => println!("I{x}"),
            Int64(x) | TimeSpan(x) => println!("I{x}"),
            UInt16(x) => println!("I{x}"),
            UInt32(x) => println!("I{x}"),
            UInt64(x) | DateTime(x) => println!("I{x}"),
        },
        _ => panic!("expected reference or scalar"),
    }
}
fn main() -> Result<(),String> {
    let mut bytes = Vec::new();
    std::io::stdin().take(nrbf::MAX_INPUT_BYTES as u64 + 1)
        .read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let doc = nrbf::parse(&bytes)?;
    for (i,v) in doc.objects {
        print!("{i} ");
        match v {
            Value::Class(c) => {
                print!("C{} ",c.values.len()); hex(&c.metadata.name); println!();
                for (key,v) in c.metadata.member_names.iter().zip(&c.values) {
                    hex(key); print!(" "); value(v);
                }
            }
            Value::Array(a) => {
                let primitive = match a.element_type {
                    nrbf::BinaryType::Primitive(kind) => kind as u8,
                    _ => 0,
                };
                println!("A[{}, {:?}, {:?}, {}]",a.values.len(),a.dimensions,a.lower_bounds,primitive);
                for v in &a.values { value(v); }
            }
            _ => value(&v),
        }
    }
    Ok(())
}
