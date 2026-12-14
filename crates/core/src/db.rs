//! Tiny JSON document store, the Rust stand-in for electerm's nedb.
//!
//! Each collection is one `<name>.json` file holding an array of JSON objects
//! keyed by their `id` field. Documents are schemaless on purpose: the shapes
//! (bookmark, theme, quick command…) are owned by the UI, exactly like electerm.
//! Writes go to a temp file then rename, so a crash never leaves half a file.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{Map, Value};

use crate::{Error, Result};

/// Collections the UI may touch. Anything else is rejected, so a compromised
/// webview can't write arbitrary files through the db API.
pub const COLLECTIONS: &[&str] = &[
    "bookmarks",
    "bookmarkGroups",
    "terminalThemes",
    "quickCommands",
    "profiles",
    "history",
    "addressBookmarks",
    "workspaces",
    "transferHistory",
    "lastStates",
    "terminalCommandHistory",
    "triggers",
];

const CONFIG: &str = "config";

/// stored encrypted when the Db has a cipher (they hold passwords / commands;
/// bookmarkGroups: folder defaults can hold a password)
const ENCRYPTED: &[&str] = &["bookmarks", "bookmarkGroups", "profiles", "history", "terminalCommandHistory", CONFIG];

pub struct Db {
    dir: PathBuf,
    cipher: Option<crate::secure::Cipher>,
    // ponytail: one global lock and whole-file rewrites; fine for thousands of
    // docs. Switch to sqlite if collections grow to ~100k.
    cache: Mutex<HashMap<String, Vec<Value>>>,
}

impl Db {
    pub fn open(dir: impl Into<PathBuf>) -> Result<Self> {
        Self::open_with(dir, None)
    }

    /// Sensitive collections are encrypted with `cipher`; plain files from
    /// before are read as they are and encrypted on their next write.
    pub fn open_with(dir: impl Into<PathBuf>, cipher: Option<crate::secure::Cipher>) -> Result<Self> {
        let dir = dir.into();
        std::fs::create_dir_all(&dir)?;
        Ok(Self { dir, cipher, cache: Mutex::new(HashMap::new()) })
    }

    fn cipher_for(&self, name: &str) -> Option<&crate::secure::Cipher> {
        self.cipher.as_ref().filter(|_| ENCRYPTED.contains(&name))
    }

    fn read<T: serde::de::DeserializeOwned>(&self, name: &str) -> Result<Option<T>> {
        match std::fs::read(self.path(name)) {
            Ok(bytes) => {
                let bytes = match &self.cipher { Some(c) => c.decrypt(&bytes)?, None => bytes };
                Ok(Some(serde_json::from_slice(&bytes)?))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn write<T: serde::Serialize + ?Sized>(&self, name: &str, value: &T) -> Result<()> {
        let json = serde_json::to_vec_pretty(value)?;
        let bytes = match self.cipher_for(name) { Some(c) => c.encrypt(&json), None => json };
        crate::secure::write_private(&self.path(name), &bytes)
    }

    fn check(name: &str) -> Result<()> {
        if COLLECTIONS.contains(&name) {
            Ok(())
        } else {
            Err(Error::msg(format!("unknown collection {name}")))
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(format!("{name}.json"))
    }

    fn with<T>(&self, name: &str, f: impl FnOnce(&mut Vec<Value>) -> T) -> Result<T> {
        let mut cache = self.cache.lock().unwrap();
        if !cache.contains_key(name) {
            let docs = self.read(name)?.unwrap_or_default();
            cache.insert(name.to_string(), docs);
        }
        Ok(f(cache.get_mut(name).unwrap()))
    }

    fn flush(&self, name: &str) -> Result<()> {
        let cache = self.cache.lock().unwrap();
        self.write(name, &cache[name])
    }

    pub fn find(&self, name: &str) -> Result<Vec<Value>> {
        Self::check(name)?;
        self.with(name, |docs| docs.clone())
    }

    /// Insert or replace documents by `id`. Order of new docs is preserved.
    pub fn upsert(&self, name: &str, new_docs: Vec<Value>) -> Result<()> {
        Self::check(name)?;
        self.with(name, |docs| {
            for doc in new_docs {
                match docs.iter_mut().find(|d| d.get("id").is_some() && d.get("id") == doc.get("id")) {
                    Some(old) => *old = doc,
                    None => docs.push(doc),
                }
            }
        })?;
        self.flush(name)
    }

    /// Shallow-merge `patch` into the doc with `id`.
    pub fn update(&self, name: &str, id: &str, patch: Map<String, Value>) -> Result<()> {
        Self::check(name)?;
        self.with(name, |docs| {
            if let Some(Value::Object(obj)) = docs.iter_mut().find(|d| d["id"] == id) {
                obj.extend(patch);
            }
        })?;
        self.flush(name)
    }

    pub fn remove(&self, name: &str, ids: &[String]) -> Result<()> {
        Self::check(name)?;
        self.with(name, |docs| {
            docs.retain(|d| !ids.iter().any(|id| d["id"] == id.as_str()));
        })?;
        self.flush(name)
    }

    /// Replace a whole collection (used for reordering and imports).
    pub fn replace_all(&self, name: &str, docs: Vec<Value>) -> Result<()> {
        Self::check(name)?;
        self.with(name, |d| *d = docs)?;
        self.flush(name)
    }

    pub fn get_config(&self) -> Result<Map<String, Value>> {
        match self.read(CONFIG)? {
            Some(Value::Object(m)) => Ok(m),
            _ => Ok(Map::new()),
        }
    }

    /// Merge `patch` into the saved config and return the result.
    pub fn save_config(&self, patch: Map<String, Value>) -> Result<Map<String, Value>> {
        let _guard = self.cache.lock().unwrap();
        let mut conf = match self.read::<Value>(CONFIG)? {
            Some(Value::Object(m)) => m,
            _ => Map::new(),
        };
        conf.extend(patch);
        self.write(CONFIG, &conf)?;
        Ok(conf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn crud_roundtrip() {
        let dir = std::env::temp_dir().join(format!("electerm-db-{}", uuid::Uuid::new_v4()));
        let db = Db::open(&dir).unwrap();
        db.upsert("bookmarks", vec![json!({"id": "a", "host": "h1"}), json!({"id": "b"})]).unwrap();
        db.upsert("bookmarks", vec![json!({"id": "a", "host": "h2"})]).unwrap();
        db.update("bookmarks", "b", json!({"title": "t"}).as_object().unwrap().clone()).unwrap();
        db.remove("bookmarks", &["x".into()]).unwrap();
        // fresh instance reads from disk
        let db2 = Db::open(&dir).unwrap();
        let docs = db2.find("bookmarks").unwrap();
        assert_eq!(docs, vec![json!({"id": "a", "host": "h2"}), json!({"id": "b", "title": "t"})]);
        db2.remove("bookmarks", &["a".into()]).unwrap();
        assert_eq!(db2.find("bookmarks").unwrap().len(), 1);
        assert!(db2.find("../etc").is_err());
        let conf = db2.save_config(json!({"fontSize": 14}).as_object().unwrap().clone()).unwrap();
        assert_eq!(conf["fontSize"], 14);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn encrypted_collections() {
        use crate::secure::Cipher;
        let dir = std::env::temp_dir().join(format!("electerm-db-{}", uuid::Uuid::new_v4()));
        // plain data from before encryption still loads, and is encrypted on write
        Db::open(&dir).unwrap().upsert("bookmarks", vec![json!({"id": "a", "password": "hunter2"})]).unwrap();
        let db = Db::open_with(&dir, Some(Cipher::new(&[1; 32]))).unwrap();
        assert_eq!(db.find("bookmarks").unwrap()[0]["password"], "hunter2");
        db.upsert("bookmarks", vec![json!({"id": "b", "password": "pw2"})]).unwrap();
        db.upsert("triggers", vec![json!({"id": "t"})]).unwrap();
        db.save_config(json!({"syncToken": "tok"}).as_object().unwrap().clone()).unwrap();
        let raw = |n: &str| std::fs::read_to_string(dir.join(format!("{n}.json"))).unwrap();
        assert!(raw("bookmarks").starts_with("enc:") && !raw("bookmarks").contains("hunter2"));
        assert!(raw("config").starts_with("enc:"));
        assert!(raw("triggers").starts_with('['), "not sensitive: stays plain");
        let again = Db::open_with(&dir, Some(Cipher::new(&[1; 32]))).unwrap();
        assert_eq!(again.find("bookmarks").unwrap().len(), 2);
        assert_eq!(again.get_config().unwrap()["syncToken"], "tok");
        assert!(Db::open_with(&dir, Some(Cipher::new(&[2; 32]))).unwrap().find("bookmarks").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
