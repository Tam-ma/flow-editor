//! JSON that is read more strictly than serde does: no name twice in an object, of which serde
//! keeps only the last, and no list in place of an object, which serde takes for its fields in turn.

use serde::de::{
    Deserialize, DeserializeOwned, Deserializer, Error, MapAccess, SeqAccess, Visitor,
};
use serde_json::{Map, Value};
use std::fmt;

struct Strict(Value);

impl<'de> Deserialize<'de> for Strict {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        struct Any;
        impl<'de> Visitor<'de> for Any {
            type Value = Strict;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E: Error>(self) -> Result<Strict, E> {
                Ok(Strict(Value::Null))
            }
            fn visit_bool<E: Error>(self, v: bool) -> Result<Strict, E> {
                Ok(Strict(v.into()))
            }
            fn visit_i64<E: Error>(self, v: i64) -> Result<Strict, E> {
                Ok(Strict(v.into()))
            }
            fn visit_u64<E: Error>(self, v: u64) -> Result<Strict, E> {
                Ok(Strict(v.into()))
            }
            fn visit_f64<E: Error>(self, v: f64) -> Result<Strict, E> {
                Ok(Strict(v.into()))
            }
            fn visit_str<E: Error>(self, v: &str) -> Result<Strict, E> {
                Ok(Strict(v.into()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Strict, A::Error> {
                let mut all = vec![];
                while let Some(Strict(v)) = seq.next_element()? {
                    all.push(v);
                }
                Ok(Strict(all.into()))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Strict, A::Error> {
                let mut all = Map::new();
                while let Some((name, Strict(v))) = map.next_entry::<String, Strict>()? {
                    if all.contains_key(&name) {
                        return Err(A::Error::custom("a name is there twice"));
                    }
                    all.insert(name, v);
                }
                Ok(Strict(all.into()))
            }
        }
        from.deserialize_any(Any)
    }
}

/// The one value in a text.
pub fn json(text: &str) -> Option<Value> {
    serde_json::from_str::<Strict>(text).ok().map(|v| v.0)
}

/// A struct from an object with its fields, and from nothing else. None of its own fields may be a
/// struct: only the outermost is looked at.
pub fn object<T: DeserializeOwned>(value: &Value) -> Option<T> {
    let value = value.is_object().then_some(value)?;
    T::deserialize(value).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_no_list_for_an_object() {
        #[derive(Debug, PartialEq, serde::Deserialize)]
        struct Two {
            a: String,
            b: u64,
        }
        let read = |text: &str| object::<Two>(&serde_json::from_str(text).unwrap());
        let two = Two {
            a: "x".into(),
            b: 1,
        };
        assert_eq!(read(r#"{"b":1,"a":"x","c":null}"#), Some(two));
        for bad in [r#"["x",1]"#, r#"{"a":"x"}"#, r#"{"a":1,"b":1}"#, "null"] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }

    #[test]
    fn reads_what_serde_reads_but_no_name_twice() {
        let text = r#"{"a":[1,-2,0.5,null,true,"x"],"b":{"a":{}}}"#;
        assert_eq!(json(text), serde_json::from_str(text).ok());
        for bad in [
            r#"{"a":1,"a":1}"#,
            r#"[{"b":{"a":1,"\u0061":2}}]"#,
            "{} {}",
            "",
            "{",
        ] {
            assert_eq!(json(bad), None, "{bad}");
        }
    }
}
