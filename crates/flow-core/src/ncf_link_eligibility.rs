//! Saved SampleGraph constraints on ordinary compensation recipients.
//! This does not decide specimen ownership or execute native callbacks. The
//! caller must separately exclude control-specimen members and resolve links.
use crate::nrbf::{self, Class, Document, Primitive, Value};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NcfLinkEligibilityStatus {
    Eligible,
    Ineligible,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NcfLinkEligibility {
    /// Exact saved values; None remains distinct from a known callback default.
    pub analysis_type: Option<i32>,
    pub third_party: Option<bool>,
    pub effective_analysis_type: i32,
    pub effective_third_party: Option<bool>,
    pub channel_config_status: String,
    pub defaulted_fields: Vec<String>,
    /// Acquisition constraints only, not authorization to create a live link.
    pub status: NcfLinkEligibilityStatus,
    pub reasons: Vec<String>,
}

fn error(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF link eligibility: {message}")
}

fn class<'a>(doc: &'a Document, value: &'a Value, name: &str) -> Result<&'a Class, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected typed class"))?;
    if c.metadata.name != name {
        return Err(error(format!("expected {name}, found {}", c.metadata.name)));
    }
    let mut names = BTreeSet::new();
    if c.values.len() != c.metadata.member_names.len()
        || c.metadata.member_types.len() != c.values.len()
        || c.metadata.member_names.iter().any(|n| !names.insert(n))
    {
        return Err(error("duplicate or mismatched class members"));
    }
    Ok(c)
}

fn field<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<Option<&'a Value>, String> {
    c.member(name).map(|v| doc.resolve(v)).transpose()
}

fn analysis_type(doc: &Document, value: &Value) -> Result<i32, String> {
    let value = if value.as_class().is_some() {
        let c = class(doc, value, "NovoCyte.ExpClass.AnalysisType")?;
        if c.metadata.member_names != ["value__"] {
            return Err(error("invalid AnalysisType enum fields"));
        }
        field(doc, c, "value__")?.ok_or_else(|| error("missing enum value"))?
    } else {
        value
    };
    match value {
        Value::Primitive(Primitive::Int32(v)) => Ok(*v),
        _ => Err(error("expected AnalysisType enum or Int32")),
    }
}

pub fn inspect_graph(bytes: &[u8]) -> Result<NcfLinkEligibility, String> {
    project_document(&nrbf::parse(bytes)?)
}

pub fn project_document(doc: &Document) -> Result<NcfLinkEligibility, String> {
    let graph = class(doc, doc.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    let analysis_type = field(doc, graph, "_assayType")?
        .map(|v| analysis_type(doc, v))
        .transpose()?;
    let mut defaulted_fields = vec![];
    // SampleGraph.OnDeserializing calls its initializer, which explicitly sets
    // AnalysisType.NONE. Record this local default without executing callbacks.
    let effective_analysis_type = analysis_type.unwrap_or_else(|| {
        defaulted_fields.push("_assayType".into());
        0
    });
    let (channel_config_status, third_party, effective_third_party) =
        match field(doc, graph, "_flChannelConfig")? {
            None => ("missing", None, None),
            Some(Value::Null) => ("null", None, None),
            Some(value) => {
                let config = class(doc, value, "NovoCyte.ExpClass.FLChannelConfig")?;
                let saved = field(doc, config, "Null")?
                    .map(|v| {
                        v.as_bool()
                            .ok_or_else(|| error("expected Boolean Null field"))
                    })
                    .transpose()?;
                // FLChannelConfig.OnDeserializing explicitly sets IsThirdParty
                // false. Its backing field really is named `Null`.
                if saved.is_none() {
                    defaulted_fields.push("_flChannelConfig.Null".into());
                }
                ("present", saved, Some(saved.unwrap_or(false)))
            }
        };
    let mut reasons = vec![];
    let blocked_analysis = matches!(effective_analysis_type, 1 | 4);
    if blocked_analysis {
        reasons.push("Saved analysis type forbids gain adjustment and compensation linking".into());
    }
    if effective_third_party == Some(true) {
        reasons.push("Saved channel configuration identifies a third-party sample".into());
    }
    let status = if blocked_analysis || effective_third_party == Some(true) {
        NcfLinkEligibilityStatus::Ineligible
    } else {
        if !matches!(effective_analysis_type, 0..=4) {
            reasons.push("Saved analysis type is unknown".into());
        }
        if effective_third_party.is_none() {
            reasons.push("Saved channel configuration is missing or null".into());
        }
        if reasons.is_empty() {
            NcfLinkEligibilityStatus::Eligible
        } else {
            NcfLinkEligibilityStatus::Unknown
        }
    };
    Ok(NcfLinkEligibility {
        analysis_type,
        third_party,
        effective_analysis_type,
        effective_third_party,
        channel_config_status: channel_config_status.into(),
        defaulted_fields,
        status,
        reasons,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::{BinaryType, ClassMetadata};
    use std::{collections::BTreeMap, sync::Arc};

    fn object(name: &str, fields: Vec<(&str, Value)>) -> Value {
        Value::Class(Class {
            metadata: Arc::new(ClassMetadata {
                name: name.into(),
                library_id: Some(1),
                member_names: fields.iter().map(|(n, _)| (*n).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn int(v: i32) -> Value {
        Value::Primitive(Primitive::Int32(v))
    }
    fn boolean(v: bool) -> Value {
        Value::Primitive(Primitive::Boolean(v))
    }
    fn config(fields: Vec<(&str, Value)>) -> Value {
        object("NovoCyte.ExpClass.FLChannelConfig", fields)
    }
    fn doc(fields: Vec<(&str, Value)>) -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::from([(1, object("NovoCyte.ExpClass.SampleGraph", fields))]),
            libraries: BTreeMap::new(),
        }
    }

    #[test]
    fn saved_analysis_and_third_party_constraints_are_independent() {
        for analysis in [0, 1, 2, 3, 4, 99] {
            for third_party in [false, true] {
                let d = doc(vec![
                    ("_assayType", int(analysis)),
                    (
                        "_flChannelConfig",
                        config(vec![("Null", boolean(third_party))]),
                    ),
                ]);
                let result = project_document(&d).unwrap();
                let expected = if third_party || matches!(analysis, 1 | 4) {
                    NcfLinkEligibilityStatus::Ineligible
                } else if analysis == 99 {
                    NcfLinkEligibilityStatus::Unknown
                } else {
                    NcfLinkEligibilityStatus::Eligible
                };
                assert_eq!(result.status, expected);
                assert_eq!(result.analysis_type, Some(analysis));
                assert_eq!(result.third_party, Some(third_party));
                assert!(result.defaulted_fields.is_empty());
            }
        }
    }

    #[test]
    fn known_defaults_do_not_erase_saved_absence_or_construct_missing_config() {
        let result = project_document(&doc(vec![("_flChannelConfig", config(vec![]))])).unwrap();
        assert_eq!(result.status, NcfLinkEligibilityStatus::Eligible);
        assert_eq!(result.analysis_type, None);
        assert_eq!(result.third_party, None);
        assert_eq!(result.effective_analysis_type, 0);
        assert_eq!(result.effective_third_party, Some(false));
        assert_eq!(
            result.defaulted_fields,
            ["_assayType", "_flChannelConfig.Null"]
        );
        for (fields, status) in [
            (vec![], "missing"),
            (vec![("_flChannelConfig", Value::Null)], "null"),
        ] {
            let result = project_document(&doc(fields)).unwrap();
            assert_eq!(result.status, NcfLinkEligibilityStatus::Unknown);
            assert_eq!(result.channel_config_status, status);
            assert_eq!(result.effective_third_party, None);
        }
    }

    #[test]
    fn follows_references_and_accepts_exact_enum_type() {
        let mut d = doc(vec![
            ("_assayType", Value::Reference(2)),
            ("_flChannelConfig", Value::Reference(3)),
        ]);
        d.objects.insert(
            2,
            object("NovoCyte.ExpClass.AnalysisType", vec![("value__", int(0))]),
        );
        d.objects
            .insert(3, config(vec![("Null", Value::Reference(4))]));
        d.objects.insert(4, boolean(false));
        assert_eq!(
            project_document(&d).unwrap().status,
            NcfLinkEligibilityStatus::Eligible
        );
    }

    #[test]
    fn malformed_present_fields_are_never_defaulted() {
        for value in [
            Value::Null,
            boolean(false),
            object("Wrong.AnalysisType", vec![("value__", int(0))]),
            object(
                "NovoCyte.ExpClass.AnalysisType",
                vec![("value__", int(0)), ("extra", int(1))],
            ),
            Value::Reference(99),
        ] {
            assert!(project_document(&doc(vec![("_assayType", value)])).is_err());
        }
        for value in [
            int(0),
            object("Wrong.FLChannelConfig", vec![]),
            config(vec![("Null", Value::Null)]),
            config(vec![("Null", int(0))]),
            config(vec![("Null", boolean(false)), ("Null", boolean(false))]),
        ] {
            assert!(project_document(&doc(vec![("_flChannelConfig", value)])).is_err());
        }
        assert!(
            project_document(&doc(vec![("_assayType", int(0)), ("_assayType", int(0))])).is_err()
        );
        let mut d = doc(vec![("_flChannelConfig", Value::Reference(2))]);
        d.objects.insert(2, Value::Reference(2));
        assert!(project_document(&d).is_err());
    }
}
