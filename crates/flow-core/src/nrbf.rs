//! Bounded, data-only reader for the typed object subset of MS-NRBF.
//!
//! Class and assembly names are inert strings: no types are loaded, constructors
//! invoked, or deserialization callbacks executed. Unknown typed classes remain
//! inspectable data. Untyped class records and remoting method records are rejected.
//! References retain object identity (including cycles); accessors never expand a
//! graph recursively. Limits apply before allocating attacker-supplied lengths.
//!
//! Wire reference: Microsoft [MS-NRBF], sections 2.1, 2.3--2.6:
//! https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-nrbf/954a0657-b901-4813-9398-4ec732fe8b32
//! https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-nrbf/aa509b5a-620a-4592-a5d8-7e9613e0a03e
//! https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-nrbf/9c62c928-db4e-43ca-aeba-146256ef67c2
//! https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-nrbf/9cc35343-b8dc-440c-8c3a-2616457cbd0f

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub const MAX_INPUT_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_OBJECTS: usize = 32_768;
pub const MAX_ARRAY_ELEMENTS: usize = 262_144;
pub const MAX_TOTAL_VALUES: usize = 1_048_576;
pub const MAX_CLASS_MEMBERS: usize = 4_096;
pub const MAX_TOTAL_MEMBERS: usize = 65_536;
pub const MAX_STRING_BYTES: usize = 1_048_576;
pub const MAX_TOTAL_STRING_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_DEPTH: usize = 64;
pub const MAX_ARRAY_RANK: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum PrimitiveType {
    Boolean = 1,
    Byte = 2,
    Char = 3,
    Decimal = 5,
    Double = 6,
    Int16 = 7,
    Int32 = 8,
    Int64 = 9,
    SByte = 10,
    Single = 11,
    TimeSpan = 12,
    DateTime = 13,
    UInt16 = 14,
    UInt32 = 15,
    UInt64 = 16,
}

impl PrimitiveType {
    fn decode(tag: u8) -> Result<Self, String> {
        Ok(match tag {
            1 => Self::Boolean,
            2 => Self::Byte,
            3 => Self::Char,
            5 => Self::Decimal,
            6 => Self::Double,
            7 => Self::Int16,
            8 => Self::Int32,
            9 => Self::Int64,
            10 => Self::SByte,
            11 => Self::Single,
            12 => Self::TimeSpan,
            13 => Self::DateTime,
            14 => Self::UInt16,
            15 => Self::UInt32,
            16 => Self::UInt64,
            _ => return Err(format!("NRBF unsupported primitive type {tag}")),
        })
    }
}

/// Exact wire primitive kinds. Floating-point bits and date/time flags are kept.
/// Decimal retains its base-ten text; it is never silently converted to f64.
#[derive(Debug, Clone, PartialEq)]
pub enum Primitive {
    Boolean(bool),
    Byte(u8),
    Char(char),
    Decimal(String),
    Double(f64),
    Int16(i16),
    Int32(i32),
    Int64(i64),
    SByte(i8),
    Single(f32),
    TimeSpan(i64),
    DateTime(u64),
    UInt16(u16),
    UInt32(u32),
    UInt64(u64),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BinaryType {
    Primitive(PrimitiveType),
    String,
    Object,
    SystemClass(String),
    Class { name: String, library_id: i32 },
    ObjectArray,
    StringArray,
    PrimitiveArray(PrimitiveType),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassMetadata {
    pub name: String,
    pub library_id: Option<i32>,
    pub member_names: Vec<String>,
    pub member_types: Vec<BinaryType>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Class {
    pub metadata: Arc<ClassMetadata>,
    pub values: Vec<Value>,
}

impl Class {
    pub fn member(&self, name: &str) -> Option<&Value> {
        self.metadata
            .member_names
            .iter()
            .position(|s| s == name)
            .and_then(|index| self.values.get(index))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Array {
    pub dimensions: Vec<usize>,
    pub lower_bounds: Vec<i32>,
    pub element_type: BinaryType,
    /// Row-major flattened elements; references are resolved through Document.
    pub values: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Reference(i32),
    String(String),
    Primitive(Primitive),
    Class(Class),
    Array(Array),
}

impl Value {
    pub fn as_str(&self) -> Option<&str> {
        if let Self::String(s) = self {
            Some(s)
        } else {
            None
        }
    }
    pub fn as_class(&self) -> Option<&Class> {
        if let Self::Class(c) = self {
            Some(c)
        } else {
            None
        }
    }
    pub fn as_array(&self) -> Option<&Array> {
        if let Self::Array(a) = self {
            Some(a)
        } else {
            None
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        if let Self::Primitive(Primitive::Boolean(b)) = self {
            Some(*b)
        } else {
            None
        }
    }
    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Self::Primitive(Primitive::Byte(v)) => Some(i64::from(*v)),
            Self::Primitive(Primitive::SByte(v)) => Some(i64::from(*v)),
            Self::Primitive(Primitive::Int16(v)) => Some(i64::from(*v)),
            Self::Primitive(Primitive::Int32(v)) => Some(i64::from(*v)),
            Self::Primitive(Primitive::Int64(v)) => Some(*v),
            Self::Primitive(Primitive::UInt16(v)) => Some(i64::from(*v)),
            Self::Primitive(Primitive::UInt32(v)) => Some(i64::from(*v)),
            Self::Primitive(Primitive::UInt64(v)) => i64::try_from(*v).ok(),
            _ => None,
        }
    }
    /// Numeric conversion for a caller that explicitly accepts f64 precision.
    /// A caller requiring exact large integers must inspect the Primitive instead.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Primitive(Primitive::Single(v)) => Some(f64::from(*v)),
            Self::Primitive(Primitive::Double(v)) => Some(*v),
            Self::Primitive(Primitive::UInt64(v)) => Some(*v as f64),
            _ => self.as_i64().map(|v| v as f64),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Document {
    pub root_id: i32,
    pub objects: BTreeMap<i32, Value>,
    pub libraries: BTreeMap<i32, String>,
}

impl Document {
    pub fn root(&self) -> Result<&Value, String> {
        self.objects
            .get(&self.root_id)
            .ok_or_else(|| "NRBF root object missing".into())
    }
    pub fn resolve<'a>(&'a self, mut value: &'a Value) -> Result<&'a Value, String> {
        for _ in 0..MAX_DEPTH {
            let Value::Reference(id) = value else {
                return Ok(value);
            };
            value = self
                .objects
                .get(id)
                .ok_or_else(|| format!("NRBF dangling reference {id}"))?;
        }
        Err("NRBF reference resolution depth exceeded".into())
    }
    pub fn member<'a>(&'a self, value: &'a Value, name: &str) -> Result<&'a Value, String> {
        let class = self
            .resolve(value)?
            .as_class()
            .ok_or("NRBF member access requires class")?;
        self.resolve(
            class
                .member(name)
                .ok_or_else(|| format!("NRBF missing member {name}"))?,
        )
    }
}

/// Read one complete, bounded NRBF data graph. Forward references and graph
/// cycles are retained, not traversed. Trailing data and unsupported records fail.
pub fn parse(bytes: &[u8]) -> Result<Document, String> {
    if bytes.len() > MAX_INPUT_BYTES {
        return Err("NRBF input byte budget exceeded".into());
    }
    let mut reader = Reader {
        bytes,
        pos: 0,
        objects: BTreeMap::new(),
        ids: BTreeSet::new(),
        libraries: BTreeMap::new(),
        metadata: BTreeMap::new(),
        string_bytes: 0,
        member_count: 0,
        value_count: 0,
    };
    reader
        .document()
        .map_err(|e| format!("{e} (byte {})", reader.pos))
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
    objects: BTreeMap<i32, Value>,
    ids: BTreeSet<i32>,
    libraries: BTreeMap<i32, String>,
    metadata: BTreeMap<i32, Arc<ClassMetadata>>,
    string_bytes: usize,
    member_count: usize,
    value_count: usize,
}

enum Record {
    Value(Value),
    Nulls(usize),
}

impl Reader<'_> {
    fn take(&mut self, count: usize) -> Result<&[u8], String> {
        let end = self.pos.checked_add(count).ok_or("NRBF length overflow")?;
        let value = self
            .bytes
            .get(self.pos..end)
            .ok_or("NRBF truncated payload")?;
        self.pos = end;
        Ok(value)
    }
    fn byte(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }
    fn i32(&mut self) -> Result<i32, String> {
        Ok(i32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn peek(&self) -> Result<u8, String> {
        self.bytes
            .get(self.pos)
            .copied()
            .ok_or_else(|| "NRBF truncated payload".into())
    }
    fn count(&mut self, limit: usize, kind: &str) -> Result<usize, String> {
        let value = usize::try_from(self.i32()?).map_err(|_| format!("NRBF negative {kind}"))?;
        if value > limit {
            return Err(format!("NRBF {kind} budget exceeded"));
        }
        Ok(value)
    }
    fn charge_values(&mut self, count: usize) -> Result<(), String> {
        self.value_count = self
            .value_count
            .checked_add(count)
            .ok_or("NRBF value count overflow")?;
        if self.value_count > MAX_TOTAL_VALUES {
            return Err("NRBF total value budget exceeded".into());
        }
        Ok(())
    }
    fn string(&mut self) -> Result<String, String> {
        let mut length = 0usize;
        let mut finished = false;
        for shift in (0..35).step_by(7) {
            let byte = self.byte()?;
            if shift == 28 && byte > 7 {
                return Err("NRBF invalid string length prefix".into());
            }
            length |= usize::from(byte & 127) << shift;
            if byte & 128 == 0 {
                finished = true;
                break;
            }
        }
        if !finished {
            return Err("NRBF invalid string length prefix".into());
        }
        self.string_bytes = self
            .string_bytes
            .checked_add(length)
            .ok_or("NRBF string size overflow")?;
        if length > MAX_STRING_BYTES || self.string_bytes > MAX_TOTAL_STRING_BYTES {
            return Err("NRBF string byte budget exceeded".into());
        }
        String::from_utf8(self.take(length)?.to_vec())
            .map_err(|_| "NRBF invalid UTF-8 string".into())
    }
    fn reserve(&mut self, id: i32, allow_negative: bool) -> Result<(), String> {
        if id == 0 || (!allow_negative && id < 0) {
            return Err("NRBF invalid object ID".into());
        }
        if self.ids.len() >= MAX_OBJECTS {
            return Err("NRBF object budget exceeded".into());
        }
        if !self.ids.insert(id) {
            return Err(format!("NRBF duplicate object ID {id}"));
        }
        Ok(())
    }
    fn library(&mut self) -> Result<(), String> {
        let id = self.i32()?;
        if id <= 0 || self.libraries.contains_key(&id) {
            return Err("NRBF invalid or duplicate library ID".into());
        }
        if self.libraries.len() >= MAX_OBJECTS {
            return Err("NRBF library budget exceeded".into());
        }
        let name = self.string()?;
        self.libraries.insert(id, name);
        Ok(())
    }
    fn library_id(&mut self) -> Result<i32, String> {
        let id = self.i32()?;
        if !self.libraries.contains_key(&id) {
            return Err(format!("NRBF unknown library ID {id}"));
        }
        Ok(id)
    }
    fn binary_type(&mut self, tag: u8) -> Result<BinaryType, String> {
        Ok(match tag {
            0 => BinaryType::Primitive(PrimitiveType::decode(self.byte()?)?),
            1 => BinaryType::String,
            2 => BinaryType::Object,
            3 => BinaryType::SystemClass(self.string()?),
            4 => BinaryType::Class {
                name: self.string()?,
                library_id: self.library_id()?,
            },
            5 => BinaryType::ObjectArray,
            6 => BinaryType::StringArray,
            7 => BinaryType::PrimitiveArray(PrimitiveType::decode(self.byte()?)?),
            _ => return Err(format!("NRBF unsupported binary type {tag}")),
        })
    }
    fn document(&mut self) -> Result<Document, String> {
        if self.byte()? != 0 {
            return Err("NRBF missing stream header".into());
        }
        let root_id = self.i32()?;
        let _header_id = self.i32()?; // MS-NRBF requires readers to ignore this field.
        if self.i32()? != 1 || self.i32()? != 0 {
            return Err("NRBF unsupported stream version".into());
        }
        loop {
            match self.peek()? {
                11 => {
                    self.byte()?;
                    break;
                }
                12 => {
                    self.byte()?;
                    self.library()?;
                }
                1 | 4..=7 | 15..=17 => {
                    self.record(0)?;
                }
                tag => return Err(format!("NRBF unsupported top-level record {tag}")),
            }
        }
        if self.pos != self.bytes.len() {
            return Err("NRBF trailing bytes after MessageEnd".into());
        }
        if !self.objects.contains_key(&root_id) {
            return Err("NRBF root object missing".into());
        }
        let document = Document {
            root_id,
            objects: std::mem::take(&mut self.objects),
            libraries: std::mem::take(&mut self.libraries),
        };
        // Every object is a flat map entry; nested values are references. This
        // check covers even unreachable objects without following graph cycles.
        for value in document.objects.values() {
            match value {
                Value::Class(class) => {
                    for (value, ty) in class.values.iter().zip(&class.metadata.member_types) {
                        validate_type(&document, value, ty)?;
                    }
                }
                Value::Array(array) => {
                    for value in &array.values {
                        validate_type(&document, value, &array.element_type)?;
                    }
                }
                _ => {}
            }
        }
        Ok(document)
    }
    fn record(&mut self, depth: usize) -> Result<Record, String> {
        if depth > MAX_DEPTH {
            return Err("NRBF nesting depth budget exceeded".into());
        }
        let tag = loop {
            let tag = self.byte()?;
            if tag != 12 {
                break tag;
            }
            self.library()?;
        };
        self.charge_values(1)?;
        let value = match tag {
            1 => {
                let id = self.i32()?;
                self.reserve(id, true)?;
                let metadata_id = self.i32()?;
                let metadata = self
                    .metadata
                    .get(&metadata_id)
                    .cloned()
                    .ok_or("NRBF unknown class metadata ID")?;
                self.class_values(id, metadata, depth)?
            }
            4 | 5 => {
                let id = self.i32()?;
                self.reserve(id, true)?;
                let name = self.string()?;
                let count = self.count(MAX_CLASS_MEMBERS, "class member")?;
                self.member_count = self
                    .member_count
                    .checked_add(count)
                    .ok_or("NRBF member overflow")?;
                if self.member_count > MAX_TOTAL_MEMBERS {
                    return Err("NRBF total member budget exceeded".into());
                }
                let mut member_names = Vec::with_capacity(count);
                let mut unique = BTreeSet::new();
                for _ in 0..count {
                    let name = self.string()?;
                    if !unique.insert(name.clone()) {
                        return Err("NRBF duplicate class member name".into());
                    }
                    member_names.push(name);
                }
                let tags = self.take(count)?.to_vec();
                let mut member_types = Vec::with_capacity(count);
                for tag in tags {
                    member_types.push(self.binary_type(tag)?);
                }
                let library_id = if tag == 5 {
                    Some(self.library_id()?)
                } else {
                    None
                };
                let metadata = Arc::new(ClassMetadata {
                    name,
                    library_id,
                    member_names,
                    member_types,
                });
                self.metadata.insert(id, metadata.clone());
                self.class_values(id, metadata, depth)?
            }
            6 => {
                let id = self.i32()?;
                self.reserve(id, false)?;
                let value = Value::String(self.string()?);
                self.objects.insert(id, value);
                Value::Reference(id)
            }
            7 | 15..=17 => self.array(tag, depth)?,
            8 => {
                let ty = PrimitiveType::decode(self.byte()?)?;
                Value::Primitive(self.primitive(ty)?)
            }
            9 => {
                let id = self.i32()?;
                if id <= 0 {
                    return Err("NRBF invalid member reference ID".into());
                }
                Value::Reference(id)
            }
            10 => Value::Null,
            13 | 14 => {
                let count = if tag == 13 {
                    usize::from(self.byte()?)
                } else {
                    self.count(MAX_ARRAY_ELEMENTS, "null run")?
                };
                if count == 0 {
                    return Err("NRBF empty null run".into());
                }
                return Ok(Record::Nulls(count));
            }
            _ => return Err(format!("NRBF unsupported record {tag}")),
        };
        Ok(Record::Value(value))
    }
    fn class_values(
        &mut self,
        id: i32,
        metadata: Arc<ClassMetadata>,
        depth: usize,
    ) -> Result<Value, String> {
        let mut values = Vec::with_capacity(metadata.member_types.len());
        for ty in &metadata.member_types {
            let value = if let BinaryType::Primitive(primitive) = ty {
                self.charge_values(1)?;
                Value::Primitive(self.primitive(*primitive)?)
            } else {
                match self.record(depth + 1)? {
                    Record::Value(value) => value,
                    Record::Nulls(_) => {
                        return Err("NRBF null runs are only valid inside arrays".into())
                    }
                }
            };
            values.push(value);
        }
        self.objects
            .insert(id, Value::Class(Class { metadata, values }));
        Ok(Value::Reference(id))
    }
    fn array(&mut self, tag: u8, depth: usize) -> Result<Value, String> {
        let id = self.i32()?;
        self.reserve(id, false)?;
        let (dimensions, lower_bounds, element_type) = if tag == 7 {
            let kind = self.byte()?;
            if kind > 5 {
                return Err("NRBF invalid binary array kind".into());
            }
            let rank = self.count(MAX_ARRAY_RANK, "array rank")?;
            // Rank-zero arrays have no useful CLR representation; reject rather
            // than infer an element count from their empty dimension product.
            if rank == 0 || (matches!(kind, 0 | 1 | 3 | 4) && rank != 1) {
                return Err("NRBF invalid array rank".into());
            }
            let mut dimensions = Vec::with_capacity(rank);
            for _ in 0..rank {
                dimensions.push(self.count(MAX_ARRAY_ELEMENTS, "array dimension")?);
            }
            let mut lower_bounds = vec![0; rank];
            if kind >= 3 {
                for bound in &mut lower_bounds {
                    *bound = self.i32()?;
                }
            }
            for (&length, &bound) in dimensions.iter().zip(&lower_bounds) {
                if length > 0 && i64::from(bound) + length as i64 - 1 > i64::from(i32::MAX) {
                    return Err("NRBF array index overflow".into());
                }
            }
            let type_tag = self.byte()?;
            let ty = self.binary_type(type_tag)?;
            if matches!(kind, 1 | 4)
                && !matches!(
                    ty,
                    BinaryType::ObjectArray
                        | BinaryType::StringArray
                        | BinaryType::PrimitiveArray(_)
                )
            {
                return Err("NRBF jagged array requires array element type".into());
            }
            (dimensions, lower_bounds, ty)
        } else {
            let length = self.count(MAX_ARRAY_ELEMENTS, "array element")?;
            let ty = match tag {
                15 => BinaryType::Primitive(PrimitiveType::decode(self.byte()?)?),
                16 => BinaryType::Object,
                17 => BinaryType::String,
                _ => unreachable!(),
            };
            (vec![length], vec![0], ty)
        };
        let count = dimensions
            .iter()
            .try_fold(1usize, |n, v| n.checked_mul(*v))
            .ok_or("NRBF array size overflow")?;
        if count > MAX_ARRAY_ELEMENTS {
            return Err("NRBF array element budget exceeded".into());
        }
        // Reserve the expanded count before allocating: compact null-run records
        // must not bypass the document-wide memory budget.
        self.charge_values(count)?;
        let mut values = Vec::with_capacity(count);
        if let BinaryType::Primitive(primitive) = element_type {
            for _ in 0..count {
                values.push(Value::Primitive(self.primitive(primitive)?));
            }
        } else {
            while values.len() < count {
                match self.record(depth + 1)? {
                    Record::Value(value) => values.push(value),
                    Record::Nulls(run) => {
                        if run > count - values.len() {
                            return Err("NRBF null run exceeds array length".into());
                        }
                        values.resize(values.len() + run, Value::Null);
                    }
                }
            }
        }
        self.objects.insert(
            id,
            Value::Array(Array {
                dimensions,
                lower_bounds,
                element_type,
                values,
            }),
        );
        Ok(Value::Reference(id))
    }
    fn primitive(&mut self, ty: PrimitiveType) -> Result<Primitive, String> {
        macro_rules! number {
            ($t:ty, $n:expr, $variant:ident) => {
                Primitive::$variant(<$t>::from_le_bytes(self.take($n)?.try_into().unwrap()))
            };
        }
        Ok(match ty {
            PrimitiveType::Boolean => match self.byte()? {
                0 => Primitive::Boolean(false),
                1 => Primitive::Boolean(true),
                _ => return Err("NRBF invalid Boolean value".into()),
            },
            PrimitiveType::Byte => Primitive::Byte(self.byte()?),
            PrimitiveType::SByte => Primitive::SByte(self.byte()? as i8),
            PrimitiveType::Char => {
                let start = self.pos;
                let first = self.byte()?;
                let width = match first {
                    0..=127 => 1,
                    0xc2..=0xdf => 2,
                    0xe0..=0xef => 3,
                    _ => return Err("NRBF invalid UTF-8 Char".into()),
                };
                self.take(width - 1)?;
                let text = std::str::from_utf8(&self.bytes[start..self.pos])
                    .map_err(|_| "NRBF invalid UTF-8 Char")?;
                Primitive::Char(text.chars().next().ok_or("NRBF empty Char")?)
            }
            PrimitiveType::Decimal => {
                let text = self.string()?;
                let unsigned = text.strip_prefix('-').unwrap_or(&text);
                let mut parts = unsigned.split('.');
                let whole = parts.next().unwrap_or("");
                let fraction = parts.next();
                if whole.is_empty()
                    || !whole.bytes().all(|b| b.is_ascii_digit())
                    || fraction
                        .is_some_and(|s| s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()))
                    || parts.next().is_some()
                {
                    return Err("NRBF invalid Decimal text".into());
                }
                // Preserve representation without rounding or binary conversion;
                // callers must explicitly implement decimal arithmetic if needed.
                Primitive::Decimal(text)
            }
            PrimitiveType::Double => number!(f64, 8, Double),
            PrimitiveType::Int16 => number!(i16, 2, Int16),
            PrimitiveType::Int32 => number!(i32, 4, Int32),
            PrimitiveType::Int64 => number!(i64, 8, Int64),
            PrimitiveType::Single => number!(f32, 4, Single),
            PrimitiveType::TimeSpan => number!(i64, 8, TimeSpan),
            PrimitiveType::DateTime => number!(u64, 8, DateTime),
            PrimitiveType::UInt16 => number!(u16, 2, UInt16),
            PrimitiveType::UInt32 => number!(u32, 4, UInt32),
            PrimitiveType::UInt64 => number!(u64, 8, UInt64),
        })
    }
}

fn validate_type(document: &Document, value: &Value, ty: &BinaryType) -> Result<(), String> {
    let value = document.resolve(value)?;
    // Exact CLR assignability is deliberately outside this wire reader. Class
    // fields may contain derived types and boxed primitives, and Object accepts
    // any data value. String/array categories can be checked without loading types.
    let valid = match ty {
        BinaryType::String => matches!(value, Value::Null | Value::String(_)),
        BinaryType::ObjectArray => {
            matches!(value, Value::Null)
                || value
                    .as_array()
                    .is_some_and(|a| !matches!(a.element_type, BinaryType::Primitive(_)))
        }
        BinaryType::StringArray => {
            matches!(value, Value::Null)
                || value
                    .as_array()
                    .is_some_and(|a| a.element_type == BinaryType::String)
        }
        BinaryType::PrimitiveArray(expected) => {
            matches!(value, Value::Null)
                || value
                    .as_array()
                    .is_some_and(|a| a.element_type == BinaryType::Primitive(*expected))
        }
        BinaryType::Primitive(_) => matches!(value, Value::Primitive(_)),
        BinaryType::Object | BinaryType::Class { .. } | BinaryType::SystemClass(_) => true,
    };
    if valid {
        Ok(())
    } else {
        Err("NRBF value disagrees with declared member type".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn i32bytes(out: &mut Vec<u8>, value: i32) {
        out.extend(value.to_le_bytes());
    }
    fn string(out: &mut Vec<u8>, value: &str) {
        let mut len = value.len();
        loop {
            let byte = (len & 127) as u8;
            len >>= 7;
            out.push(byte | if len > 0 { 128 } else { 0 });
            if len == 0 {
                break;
            }
        }
        out.extend(value.as_bytes());
    }
    fn header() -> Vec<u8> {
        let mut out = vec![0];
        for value in [1, -1, 1, 0] {
            i32bytes(&mut out, value);
        }
        out
    }
    fn finish(mut out: Vec<u8>) -> Vec<u8> {
        out.push(11);
        out
    }
    fn text_object(out: &mut Vec<u8>, id: i32, text: &str) {
        out.push(6);
        i32bytes(out, id);
        string(out, text);
    }
    fn reference(out: &mut Vec<u8>, id: i32) {
        out.push(9);
        i32bytes(out, id);
    }
    fn object_array(out: &mut Vec<u8>, id: i32, count: i32) {
        out.push(16);
        i32bytes(out, id);
        i32bytes(out, count);
    }
    fn primitive_array(out: &mut Vec<u8>, id: i32, count: i32, ty: u8) {
        out.push(15);
        i32bytes(out, id);
        i32bytes(out, count);
        out.push(ty);
    }
    fn class(out: &mut Vec<u8>, id: i32, name: &str, members: &[(&str, u8)], info: &[u8]) {
        out.push(4);
        i32bytes(out, id);
        string(out, name);
        i32bytes(out, members.len() as i32);
        for (name, _) in members {
            string(out, name);
        }
        for (_, ty) in members {
            out.push(*ty);
        }
        out.extend(info);
    }
    fn simple() -> Vec<u8> {
        let mut out = header();
        text_object(&mut out, 1, "instrument λ");
        finish(out)
    }
    fn rejected(bytes: &[u8], message: &str) {
        let error = parse(bytes).expect_err("payload should fail");
        assert!(
            error.contains(message),
            "{error:?} does not contain {message:?}"
        );
    }

    #[test]
    fn reads_utf8_and_complete_header() {
        let document = parse(&simple()).unwrap();
        assert_eq!(document.root().unwrap().as_str(), Some("instrument λ"));
        assert_eq!(document.objects.len(), 1);
    }

    #[test]
    fn typed_classes_reuse_metadata_and_preserve_inherited_field_names() {
        let mut out = header();
        object_array(&mut out, 1, 2);
        class(
            &mut out,
            2,
            "Unknown.Instrument",
            &[("Base+gain", 0), ("name", 1)],
            &[11],
        );
        out.extend(1.25f32.to_le_bytes());
        text_object(&mut out, 3, "blue");
        out.push(1);
        i32bytes(&mut out, 4);
        i32bytes(&mut out, 2);
        out.extend(2.5f32.to_le_bytes());
        reference(&mut out, 3);
        let document = parse(&finish(out)).unwrap();
        let array = document.root().unwrap().as_array().unwrap();
        let first = document.resolve(&array.values[0]).unwrap();
        let second = document.resolve(&array.values[1]).unwrap();
        assert_eq!(
            document.member(first, "Base+gain").unwrap().as_f64(),
            Some(1.25)
        );
        assert_eq!(
            document.member(second, "Base+gain").unwrap().as_f64(),
            Some(2.5)
        );
        assert_eq!(
            document.member(second, "name").unwrap().as_str(),
            Some("blue")
        );
        assert!(Arc::ptr_eq(
            &first.as_class().unwrap().metadata,
            &second.as_class().unwrap().metadata
        ));
    }

    #[test]
    fn custom_library_and_class_additional_type_are_inert_metadata() {
        let mut out = header();
        out.push(12);
        i32bytes(&mut out, 99);
        string(&mut out, "Untrusted.Callbacks, Version=1.0.0.0");
        out.push(5);
        i32bytes(&mut out, 1);
        string(&mut out, "Any.CallbackClass");
        i32bytes(&mut out, 1);
        string(&mut out, "child");
        out.push(4);
        string(&mut out, "Any.Child");
        i32bytes(&mut out, 99);
        i32bytes(&mut out, 99);
        out.push(10);
        let document = parse(&finish(out)).unwrap();
        let root = document.root().unwrap();
        assert_eq!(root.as_class().unwrap().metadata.library_id, Some(99));
        assert_eq!(
            document.libraries[&99],
            "Untrusted.Callbacks, Version=1.0.0.0"
        );
        assert_eq!(document.member(root, "child").unwrap(), &Value::Null);
    }

    #[test]
    fn forward_references_and_self_cycles_do_not_expand() {
        let mut out = header();
        object_array(&mut out, 1, 3);
        reference(&mut out, 2);
        reference(&mut out, 1);
        reference(&mut out, 2);
        text_object(&mut out, 2, "later");
        let document = parse(&finish(out)).unwrap();
        let root = document.root().unwrap();
        let array = root.as_array().unwrap();
        assert_eq!(
            document.resolve(&array.values[0]).unwrap().as_str(),
            Some("later")
        );
        assert!(std::ptr::eq(
            document.resolve(&array.values[1]).unwrap(),
            root
        ));
        assert!(std::ptr::eq(
            document.resolve(&array.values[0]).unwrap(),
            document.resolve(&array.values[2]).unwrap()
        ));
    }

    #[test]
    fn negative_inline_class_id_is_valid_but_negative_member_reference_is_not() {
        let mut out = header();
        object_array(&mut out, 1, 1);
        class(&mut out, -2, "SomeEnum", &[("value__", 0)], &[8]);
        i32bytes(&mut out, 7);
        let document = parse(&finish(out)).unwrap();
        let array = document.root().unwrap().as_array().unwrap();
        assert_eq!(
            document
                .member(&array.values[0], "value__")
                .unwrap()
                .as_i64(),
            Some(7)
        );
        let mut bad = header();
        object_array(&mut bad, 1, 1);
        reference(&mut bad, -2);
        rejected(&finish(bad), "invalid member reference");
    }

    #[test]
    fn preserves_float_bits_and_full_unsigned_integer_values() {
        let mut out = header();
        object_array(&mut out, 1, 4);
        out.extend([8, 11]);
        out.extend(0x80000000u32.to_le_bytes());
        out.extend([8, 11]);
        out.extend(0x7fc01234u32.to_le_bytes());
        out.extend([8, 6]);
        out.extend(0x7ff8000012345678u64.to_le_bytes());
        out.extend([8, 16]);
        out.extend(u64::MAX.to_le_bytes());
        let document = parse(&finish(out)).unwrap();
        let values = &document.root().unwrap().as_array().unwrap().values;
        let Value::Primitive(Primitive::Single(negative_zero)) = values[0] else {
            panic!()
        };
        let Value::Primitive(Primitive::Single(nan32)) = values[1] else {
            panic!()
        };
        let Value::Primitive(Primitive::Double(nan64)) = values[2] else {
            panic!()
        };
        assert_eq!(negative_zero.to_bits(), 0x80000000);
        assert_eq!(nan32.to_bits(), 0x7fc01234);
        assert_eq!(nan64.to_bits(), 0x7ff8000012345678);
        assert_eq!(values[3], Value::Primitive(Primitive::UInt64(u64::MAX)));
        assert_eq!(values[3].as_i64(), None);
    }

    #[test]
    fn dates_times_decimal_and_char_remain_typed() {
        let mut out = header();
        object_array(&mut out, 1, 5);
        out.extend([8, 13]);
        out.extend(0xc000000000000123u64.to_le_bytes());
        out.extend([8, 12]);
        out.extend((-12345i64).to_le_bytes());
        out.extend([8, 5]);
        string(&mut out, "-12345678901234567890.000001");
        out.extend([8, 3]);
        out.extend("λ".as_bytes());
        out.extend([8, 1, 1]);
        let document = parse(&finish(out)).unwrap();
        let values = &document.root().unwrap().as_array().unwrap().values;
        assert_eq!(
            values[0],
            Value::Primitive(Primitive::DateTime(0xc000000000000123))
        );
        assert_eq!(values[1], Value::Primitive(Primitive::TimeSpan(-12345)));
        assert_eq!(
            values[2],
            Value::Primitive(Primitive::Decimal("-12345678901234567890.000001".into()))
        );
        assert_eq!(values[3], Value::Primitive(Primitive::Char('λ')));
        assert_eq!(values[4].as_bool(), Some(true));
        assert!(values[..4].iter().all(|v| v.as_f64().is_none()));
    }

    #[test]
    fn reads_all_integer_widths_in_primitive_arrays() {
        for (ty, bytes, expected) in [
            (2, vec![255], 255),
            (7, (-32768i16).to_le_bytes().to_vec(), -32768),
            (8, (-2147483648i32).to_le_bytes().to_vec(), -2147483648),
            (9, i64::MIN.to_le_bytes().to_vec(), i64::MIN),
            (10, vec![128], -128),
            (14, u16::MAX.to_le_bytes().to_vec(), 65535),
            (15, u32::MAX.to_le_bytes().to_vec(), 4294967295),
        ] {
            let mut out = header();
            primitive_array(&mut out, 1, 1, ty);
            out.extend(bytes);
            let document = parse(&finish(out)).unwrap();
            assert_eq!(
                document.root().unwrap().as_array().unwrap().values[0].as_i64(),
                Some(expected)
            );
        }
    }

    #[test]
    fn string_array_null_runs_do_not_consume_following_records() {
        let mut out = header();
        out.push(17);
        i32bytes(&mut out, 1);
        i32bytes(&mut out, 260);
        out.extend([13, 2]);
        text_object(&mut out, 2, "middle");
        out.push(14);
        i32bytes(&mut out, 256);
        reference(&mut out, 2);
        let document = parse(&finish(out)).unwrap();
        let array = document.root().unwrap().as_array().unwrap();
        assert_eq!(array.values.len(), 260);
        assert!(array.values[..2]
            .iter()
            .chain(array.values[3..259].iter())
            .all(|v| *v == Value::Null));
        assert_eq!(
            document.resolve(&array.values[259]).unwrap().as_str(),
            Some("middle")
        );
    }

    #[test]
    fn rectangular_offset_array_preserves_shape_bounds_and_order() {
        let mut out = header();
        out.push(7);
        i32bytes(&mut out, 1);
        out.push(5);
        i32bytes(&mut out, 2);
        i32bytes(&mut out, 2);
        i32bytes(&mut out, 3);
        i32bytes(&mut out, -1);
        i32bytes(&mut out, 4);
        out.extend([0, 8]);
        for n in 1..=6 {
            i32bytes(&mut out, n);
        }
        let document = parse(&finish(out)).unwrap();
        let array = document.root().unwrap().as_array().unwrap();
        assert_eq!(array.dimensions, [2, 3]);
        assert_eq!(array.lower_bounds, [-1, 4]);
        assert_eq!(
            array
                .values
                .iter()
                .map(|v| v.as_i64().unwrap())
                .collect::<Vec<_>>(),
            [1, 2, 3, 4, 5, 6]
        );
    }

    #[test]
    fn jagged_array_keeps_inner_arrays_and_null_entries() {
        let mut out = header();
        out.push(7);
        i32bytes(&mut out, 1);
        out.push(1);
        i32bytes(&mut out, 1);
        i32bytes(&mut out, 3);
        out.extend([7, 11]);
        primitive_array(&mut out, 2, 2, 11);
        out.extend(1.25f32.to_le_bytes());
        out.extend(2.5f32.to_le_bytes());
        out.push(10);
        primitive_array(&mut out, 3, 0, 11);
        let document = parse(&finish(out)).unwrap();
        let array = document.root().unwrap().as_array().unwrap();
        assert_eq!(
            document
                .resolve(&array.values[0])
                .unwrap()
                .as_array()
                .unwrap()
                .values[1]
                .as_f64(),
            Some(2.5)
        );
        assert_eq!(array.values[1], Value::Null);
        assert!(document
            .resolve(&array.values[2])
            .unwrap()
            .as_array()
            .unwrap()
            .values
            .is_empty());
    }

    #[test]
    fn rejects_every_truncated_prefix_and_trailing_bytes() {
        let valid = simple();
        for cut in 0..valid.len() {
            assert!(parse(&valid[..cut]).is_err(), "cut {cut}");
        }
        let mut trailing = valid;
        trailing.push(0);
        rejected(&trailing, "trailing bytes");
    }

    #[test]
    fn duplicate_ids_dangling_references_and_missing_roots_fail() {
        let mut duplicate = header();
        text_object(&mut duplicate, 1, "a");
        text_object(&mut duplicate, 1, "b");
        rejected(&finish(duplicate), "duplicate object");
        let mut nested = header();
        object_array(&mut nested, 1, 1);
        object_array(&mut nested, 1, 0);
        rejected(&finish(nested), "duplicate object");
        let mut dangling = header();
        object_array(&mut dangling, 1, 1);
        reference(&mut dangling, 77);
        rejected(&finish(dangling), "dangling reference");
        let mut missing = header();
        text_object(&mut missing, 2, "a");
        rejected(&finish(missing), "root object missing");
    }

    #[test]
    fn duplicate_members_and_unknown_metadata_or_libraries_fail() {
        let mut out = header();
        class(&mut out, 1, "Bad", &[("same", 2), ("same", 2)], &[]);
        rejected(&finish(out), "duplicate class member");
        let mut out = header();
        out.push(1);
        i32bytes(&mut out, 1);
        i32bytes(&mut out, 99);
        rejected(&finish(out), "unknown class metadata");
        let mut out = header();
        out.push(5);
        i32bytes(&mut out, 1);
        string(&mut out, "Bad");
        i32bytes(&mut out, 0);
        i32bytes(&mut out, 99);
        rejected(&finish(out), "unknown library");
        let mut out = header();
        for _ in 0..2 {
            out.push(12);
            i32bytes(&mut out, 1);
            string(&mut out, "Library");
        }
        rejected(&finish(out), "duplicate library");
    }

    #[test]
    fn rejects_method_records_and_untyped_classes_without_loading_types() {
        for tag in [2, 3, 21, 22, 255] {
            let mut out = header();
            out.push(tag);
            rejected(&finish(out), "unsupported top-level record");
        }
        let mut out = header();
        object_array(&mut out, 1, 1);
        out.push(21);
        rejected(&finish(out), "unsupported record");
    }

    #[test]
    fn rejects_type_confusion_even_through_forward_references() {
        let mut out = header();
        out.push(17);
        i32bytes(&mut out, 1);
        i32bytes(&mut out, 1);
        reference(&mut out, 2);
        primitive_array(&mut out, 2, 1, 8);
        i32bytes(&mut out, 7);
        rejected(&finish(out), "disagrees with declared");
        let mut out = header();
        class(&mut out, 1, "Typed", &[("samples", 7)], &[11]);
        primitive_array(&mut out, 2, 1, 6);
        out.extend(1.0f64.to_le_bytes());
        rejected(&finish(out), "disagrees with declared");
    }

    #[test]
    fn rejects_invalid_primitive_utf8_and_length_encoding() {
        for bytes in [
            vec![8, 1, 2],
            vec![8, 17],
            vec![8, 18],
            vec![8, 4],
            vec![8, 3, 0xff],
            vec![8, 3, 0xed, 0xa0, 0x80],
        ] {
            let mut out = header();
            object_array(&mut out, 1, 1);
            out.extend(bytes);
            assert!(parse(&finish(out)).is_err());
        }
        for suffix in [vec![1, 0xff], vec![0xff, 0xff, 0xff, 0xff, 0xff]] {
            let mut out = header();
            out.push(6);
            i32bytes(&mut out, 1);
            out.extend(suffix);
            assert!(parse(&finish(out)).is_err());
        }
        for invalid in ["", "+1", "1.", ".5", "NaN", "1.2.3"] {
            let mut out = header();
            object_array(&mut out, 1, 1);
            out.extend([8, 5]);
            string(&mut out, invalid);
            rejected(&finish(out), "invalid Decimal");
        }
    }

    #[test]
    fn null_runs_must_fit_arrays_and_cannot_replace_class_members() {
        for (count, bytes) in [
            (1, vec![13, 2]),
            (1, vec![13, 0]),
            (1, vec![14, 255, 255, 255, 255]),
        ] {
            let mut out = header();
            object_array(&mut out, 1, count);
            out.extend(bytes);
            assert!(parse(&finish(out)).is_err());
        }
        let mut out = header();
        class(&mut out, 1, "Bad", &[("a", 2)], &[]);
        out.extend([13, 1]);
        rejected(&finish(out), "only valid inside arrays");
    }

    #[test]
    fn declared_allocation_lengths_fail_before_allocating_payload() {
        let mut out = header();
        primitive_array(&mut out, 1, i32::MAX, 2);
        rejected(&finish(out), "budget exceeded");
        let mut out = header();
        class(&mut out, 1, "Bad", &[], &[]);
        // ClassInfo member count is the last four bytes for this zero-member record.
        let offset = out.len() - 4;
        out[offset..].copy_from_slice(&i32::MAX.to_le_bytes());
        rejected(&finish(out), "member budget");
        let mut out = header();
        out.push(6);
        i32bytes(&mut out, 1);
        out.extend([0xff, 0xff, 0xff, 0xff, 7]);
        rejected(&finish(out), "string byte budget");
        let mut out = header();
        out.push(7);
        i32bytes(&mut out, 1);
        out.push(2);
        i32bytes(&mut out, i32::MAX);
        rejected(&finish(out), "array rank budget");
        rejected(&vec![0; MAX_INPUT_BYTES + 1], "input byte budget");
    }

    #[test]
    fn nested_records_are_bounded_but_reference_cycles_are_allowed() {
        let mut out = header();
        for id in 1..=(MAX_DEPTH as i32 + 2) {
            object_array(&mut out, id, 1);
        }
        out.push(10);
        rejected(&finish(out), "nesting depth budget");
    }

    #[test]
    fn many_compact_null_runs_cannot_bypass_total_value_budget() {
        let mut out = header();
        object_array(&mut out, 1, 5);
        for id in 2..=6 {
            object_array(&mut out, id, MAX_ARRAY_ELEMENTS as i32);
            out.push(14);
            i32bytes(&mut out, MAX_ARRAY_ELEMENTS as i32);
        }
        rejected(&finish(out), "total value budget");
    }

    #[test]
    fn accessor_stops_a_manually_constructed_reference_chain_cycle() {
        let document = Document {
            root_id: 1,
            objects: BTreeMap::from([(1, Value::Reference(2)), (2, Value::Reference(1))]),
            libraries: BTreeMap::new(),
        };
        assert!(document
            .resolve(document.root().unwrap())
            .unwrap_err()
            .contains("resolution depth"));
    }
    #[test]
    fn aggregate_object_member_and_string_budgets_are_enforced() {
        let mut objects = header();
        for id in 1..=(MAX_OBJECTS as i32 + 1) {
            text_object(&mut objects, id, "");
        }
        rejected(&finish(objects), "object budget");

        let mut strings = header();
        let text = "x".repeat(MAX_STRING_BYTES);
        for id in 1..=9 {
            text_object(&mut strings, id, &text);
        }
        rejected(&finish(strings), "string byte budget");

        let names: Vec<_> = (0..MAX_CLASS_MEMBERS)
            .map(|i| format!("field{i}"))
            .collect();
        let members: Vec<_> = names.iter().map(|n| (n.as_str(), 0)).collect();
        let mut classes = header();
        for id in 1..=17 {
            class(
                &mut classes,
                id,
                "ManyMembers",
                &members,
                &vec![1; MAX_CLASS_MEMBERS],
            );
            classes.extend(std::iter::repeat_n(0, MAX_CLASS_MEMBERS));
        }
        rejected(&finish(classes), "total member budget");
    }

    #[test]
    fn product_dimension_overflow_and_invalid_array_bounds_are_rejected() {
        let mut product = header();
        product.push(7);
        i32bytes(&mut product, 1);
        product.push(2);
        i32bytes(&mut product, 2);
        i32bytes(&mut product, 1000);
        i32bytes(&mut product, 1000);
        product.extend([0, 8]);
        rejected(&finish(product), "array element budget");
        let mut bounds = header();
        bounds.push(7);
        i32bytes(&mut bounds, 1);
        bounds.push(3);
        i32bytes(&mut bounds, 1);
        i32bytes(&mut bounds, 2);
        i32bytes(&mut bounds, i32::MAX);
        bounds.extend([0, 8]);
        rejected(&finish(bounds), "array index overflow");
        let mut empty = header();
        empty.push(7);
        i32bytes(&mut empty, 1);
        empty.push(2);
        i32bytes(&mut empty, 0);
        rejected(&finish(empty), "invalid array rank");
    }

    #[test]
    fn nested_library_record_does_not_consume_an_array_slot() {
        let mut out = header();
        object_array(&mut out, 1, 1);
        out.push(12);
        i32bytes(&mut out, 1);
        string(&mut out, "Independent namespace");
        text_object(&mut out, 2, "value");
        let doc = parse(&finish(out)).unwrap();
        let array = doc.root().unwrap().as_array().unwrap();
        assert_eq!(array.values.len(), 1);
        assert_eq!(
            doc.resolve(&array.values[0]).unwrap().as_str(),
            Some("value")
        );
    }

    #[test]
    fn deterministic_byte_mutations_never_panic() {
        let mut sample = header();
        class(
            &mut sample,
            1,
            "Instrument",
            &[("gain", 0), ("name", 1), ("children", 5)],
            &[11],
        );
        sample.extend(2.5f32.to_le_bytes());
        text_object(&mut sample, 2, "hello");
        object_array(&mut sample, 3, 2);
        reference(&mut sample, 1);
        out_null(&mut sample);
        let sample = finish(sample);
        for index in 0..sample.len() {
            for byte in [0, 1, 11, 127, 128, 255] {
                let mut mutated = sample.clone();
                mutated[index] = byte;
                assert!(
                    std::panic::catch_unwind(|| parse(&mutated)).is_ok(),
                    "offset {index}, byte {byte}"
                );
            }
        }
        fn out_null(out: &mut Vec<u8>) {
            out.push(10);
        }
    }
}
