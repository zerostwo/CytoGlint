//! User fields on planned imports. Acquisition metadata stays immutable, including
//! when an editable field takes the name originally supplied by the file.
use crate::{event_export::reserved, sample_details::visible, session::Sample};
use std::collections::{BTreeMap, HashSet};

type Fields = BTreeMap<String, String>;

// A vendor field may be legitimate acquisition metadata but not a valid
// editable field. Leave such entries solely in the original FCS metadata.
fn editable(key: &str, value: &str) -> bool {
    !reserved(key)
        && visible(key, value)
        && crate::annotations::Annotations {
            keywords: [(key.to_owned(), value.to_owned())].into(),
            ..Default::default()
        }
        .validate()
        .is_ok()
}

impl Sample {
    #[cfg(any(feature = "wasm", test))]
    pub(super) fn install_planned_keywords(&mut self, keywords: Fields) -> Result<(), String> {
        let mut annotations = crate::annotations::Annotations {
            keywords,
            ..Default::default()
        };
        annotations.validate()?;
        if annotations.keywords.keys().any(|key| reserved(key)) {
            return Err("Use custom keywords only".into());
        }
        let mut used: HashSet<_> = annotations
            .keywords
            .keys()
            .map(|k| k.to_uppercase())
            .collect();
        // Reserve all names before assigning the first alias. A file can already
        // contain ADT(1), even if that entry sorts after ADT.
        let mut taken = used.clone();
        taken.extend(self.original.metadata.keys().map(|k| k.to_uppercase()));
        for (key, value) in &self.original.metadata {
            if !editable(key, value) {
                continue;
            }
            if annotations.keywords.len() == 128 {
                return Err("Invalid working notes or too many keywords".into());
            }
            let name = if used.insert(key.to_uppercase()) {
                key.clone()
            } else {
                let alias = (1usize..)
                    .map(|n| format!("{key}({n})"))
                    .find(|k| taken.insert(k.to_uppercase()))
                    .unwrap();
                self.imported_keyword_aliases
                    .insert(key.clone(), alias.clone());
                alias
            };
            annotations.keywords.insert(name, value.clone());
        }
        annotations.validate()?;
        if !annotations.keywords.is_empty() {
            self.annotations = Some(annotations);
        }
        Ok(())
    }

    pub(crate) fn validate_imported_aliases(&self) -> Result<(), String> {
        if self.imported_keyword_aliases.is_empty() {
            return Ok(());
        }
        let mut names: HashSet<_> = self
            .original
            .metadata
            .keys()
            .map(|k| k.to_uppercase())
            .collect();
        if self.imported_keyword_aliases.len() > 128
            || self.imported_keyword_aliases.iter().any(|(key, alias)| {
                self.original
                    .metadata
                    .get(key)
                    .is_none_or(|value| !editable(key, value))
                    || alias.encode_utf16().count() > 80
                    || !names.insert(alias.to_uppercase())
                    || !alias
                        .strip_prefix(key)
                        .and_then(|s| s.strip_prefix('('))
                        .and_then(|s| s.strip_suffix(')'))
                        .and_then(|s| s.parse::<u32>().ok())
                        .is_some_and(|n| n > 0 && *alias == format!("{key}({n})"))
            })
        {
            return Err("Invalid imported keyword alias".into());
        }
        Ok(())
    }

    // Only an export with working keywords enabled uses the collision aliases.
    // If the user changed the alias's value later, the writer preserves both.
    pub(crate) fn keyword_export_metadata(&self, source: &Fields) -> Result<Fields, String> {
        self.validate_imported_aliases()?;
        let mut result = source.clone();
        for (name, alias) in &self.imported_keyword_aliases {
            if let Some(value) = result.remove(name) {
                if result.insert(alias.clone(), value).is_some() {
                    return Err("Duplicate imported keyword alias".into());
                }
            }
        }
        Ok(result)
    }
}
