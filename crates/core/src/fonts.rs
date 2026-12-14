//! Installed font families, for the font picker (electerm uses the font-list npm package).

/// Sorted, de-duplicated family names. Scans the system font dirs, so call it on demand.
pub fn families() -> Vec<String> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    let mut names: Vec<String> = db
        .faces()
        .filter_map(|f| f.families.first().map(|(name, _)| name.clone()))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup();
    names
}

#[cfg(test)]
mod tests {
    #[test]
    fn lists_something_sorted() {
        let f = super::families();
        assert!(f.windows(2).all(|w| w[0].to_lowercase() <= w[1].to_lowercase()));
    }
}
