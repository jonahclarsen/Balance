//! Large values travel to the relay once, as content-addressed assets.
//!
//! Image data URLs (and any other very large string) used to ride inside every
//! batch and checkpoint that mentioned them, so each compaction re-sent every
//! image to every device. Before sealing, a relay envelope now cuts each large
//! JSON string literal out of an operation's `payload_json` text and records
//! where it was. The literal's exact text becomes an asset named by a keyed
//! token, so the relay cannot recognise content and the same image is stored
//! and downloaded once. A receiver splices the literals back byte for byte,
//! taking them from its own database when it already has them.
//!
//! The transformation works on JSON text, never on parsed values, so a
//! restored operation is identical to the original whatever produced it.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Cursor;
use std::ops::Range;

use hmac::{Hmac, Mac};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use super::crypto::SyncKey;
use super::{Error, Op, Result};

/// Literals at least this long (escaped bytes between the quotes) become
/// assets. Image data URLs are far larger; ordinary text stays inline.
pub(crate) const MIN_ASSET_LITERAL: usize = 16 * 1024;

/// One literal removed from `ops[op].payload_json`. `offset` is the byte
/// position between the quotes of the empty literal left behind.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct External {
    pub op: usize,
    pub offset: usize,
    pub token: String,
}

#[derive(Debug, Default)]
pub(crate) struct Externalized {
    pub ops: Vec<Op>,
    pub externals: Vec<External>,
    /// Token -> literal text, for uploading the assets this envelope needs.
    pub literals: BTreeMap<String, String>,
}

impl Externalized {
    pub fn tokens(&self) -> Vec<String> {
        self.literals.keys().cloned().collect()
    }
}

/// Byte ranges of every string literal's contents (excluding its quotes),
/// object keys included. Input is JSON text written by a JSON serializer.
pub(crate) fn string_literals(text: &str) -> Vec<Range<usize>> {
    let bytes = text.as_bytes();
    let mut ranges = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'"' {
            index += 1;
            continue;
        }
        let start = index + 1;
        let mut cursor = start;
        while cursor < bytes.len() && bytes[cursor] != b'"' {
            // Every escape is a backslash and one ASCII byte (`\uXXXX` keeps
            // its hex digits as ordinary bytes), so skipping one byte suffices.
            cursor += if bytes[cursor] == b'\\' { 2 } else { 1 };
        }
        if cursor >= bytes.len() {
            break;
        }
        ranges.push(start..cursor);
        index = cursor + 1;
    }
    ranges
}

pub(crate) fn asset_token(key: &SyncKey, literal: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC accepts any key");
    mac.update(b"balance-relay-asset-v1\0");
    mac.update(literal.as_bytes());
    super::hex(&mac.finalize().into_bytes()[..16])
}

/// Move every large literal of `ops` into assets.
pub(crate) fn externalize(key: &SyncKey, ops: &[Op]) -> Externalized {
    let mut result = Externalized::default();
    let mut tokens: HashMap<&str, String> = HashMap::new();
    for (op_index, op) in ops.iter().enumerate() {
        let text = op.payload_json.as_str();
        let mut stripped = String::with_capacity(text.len().min(64 * 1024));
        let mut copied = 0;
        for range in string_literals(text) {
            if range.len() < MIN_ASSET_LITERAL {
                continue;
            }
            stripped.push_str(&text[copied..range.start]);
            let literal = &text[range.clone()];
            let token = tokens
                .entry(literal)
                .or_insert_with(|| asset_token(key, literal))
                .clone();
            result.externals.push(External {
                op: op_index,
                offset: stripped.len(),
                token: token.clone(),
            });
            result
                .literals
                .entry(token)
                .or_insert_with(|| literal.to_string());
            copied = range.end;
        }
        let mut op = op.clone();
        if copied > 0 {
            stripped.push_str(&text[copied..]);
            op.payload_json = stripped;
        }
        result.ops.push(op);
    }
    result
}

pub(crate) fn needed_tokens(externals: &[External]) -> HashSet<String> {
    externals
        .iter()
        .map(|external| external.token.clone())
        .collect()
}

/// Put literals back. Each external must point at an empty literal of the
/// stripped text, in increasing order per operation.
pub(crate) fn rehydrate(
    ops: &mut [Op],
    externals: &[External],
    literals: &HashMap<String, String>,
) -> Result<()> {
    let mut by_op: BTreeMap<usize, Vec<&External>> = BTreeMap::new();
    for external in externals {
        if external.op >= ops.len() {
            return Err(Error::Codec(
                "relay asset refers to a missing operation".into(),
            ));
        }
        by_op.entry(external.op).or_default().push(external);
    }
    for (op_index, entries) in by_op {
        let text = &ops[op_index].payload_json;
        let empty_literals: HashSet<usize> = string_literals(text)
            .into_iter()
            .filter(|range| range.is_empty())
            .map(|range| range.start)
            .collect();
        let mut restored = String::with_capacity(text.len());
        let mut copied = 0;
        for external in entries {
            if external.offset < copied
                || (external.offset == copied && copied != 0)
                || !empty_literals.contains(&external.offset)
            {
                return Err(Error::Codec("relay asset position is invalid".into()));
            }
            let literal = literals
                .get(&external.token)
                .ok_or_else(|| Error::Codec("relay asset is unavailable".into()))?;
            restored.push_str(&text[copied..external.offset]);
            restored.push_str(literal);
            copied = external.offset;
        }
        restored.push_str(&text[copied..]);
        ops[op_index].payload_json = restored;
    }
    Ok(())
}

/// Literals for `wanted` tokens that this database already holds: in its
/// operation log (whose checkpoint carries every retained image), in
/// undo/redo history, or in materialized image records.
pub(crate) fn find_local_literals(
    conn: &Connection,
    key: &SyncKey,
    wanted: &HashSet<String>,
) -> Result<HashMap<String, String>> {
    let mut found = HashMap::new();
    if wanted.is_empty() {
        return Ok(found);
    }
    let scan = |text: &str, found: &mut HashMap<String, String>| {
        for range in string_literals(text) {
            if range.len() < MIN_ASSET_LITERAL {
                continue;
            }
            let literal = &text[range];
            let token = asset_token(key, literal);
            if wanted.contains(&token) && !found.contains_key(&token) {
                found.insert(token, literal.to_string());
            }
        }
        found.len() == wanted.len()
    };
    let sources = [
        "SELECT payload_json FROM operations ORDER BY type = 'replace_full_state' DESC",
        "SELECT undo_operation_json || redo_operation_json FROM history_entries",
    ];
    for sql in sources {
        let Ok(mut statement) = conn.prepare(sql) else {
            continue;
        };
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let text: String = row.get(0)?;
            if scan(&text, &mut found) {
                return Ok(found);
            }
        }
    }
    if let Ok(mut statement) =
        conn.prepare("SELECT value_json FROM state_entities WHERE collection = 'images'")
    {
        let mut rows = statement.query([])?;
        let mut reader = crate::list_storage::Reader::new(conn);
        while let Some(row) = rows.next()? {
            let value = reader.read(row.get(0)?).map_err(Error::Codec)?;
            if scan(&value.to_string(), &mut found) {
                break;
            }
        }
    }
    Ok(found)
}

pub(crate) fn seal_asset(key: &SyncKey, literal: &str) -> Result<Vec<u8>> {
    let compressed = zstd::stream::encode_all(Cursor::new(literal.as_bytes()), 3)
        .map_err(|error| Error::Codec(format!("compression: {error}")))?;
    key.seal(&compressed)
}

/// Decrypt an asset and prove it is the literal its token names.
pub(crate) fn open_asset(key: &SyncKey, token: &str, ciphertext: &[u8]) -> Result<String> {
    let compressed = key.open(ciphertext)?;
    let bytes = zstd::stream::decode_all(Cursor::new(compressed))
        .map_err(|error| Error::Codec(format!("decompression: {error}")))?;
    let literal =
        String::from_utf8(bytes).map_err(|_| Error::Codec("relay asset is not text".into()))?;
    if asset_token(key, &literal) != token {
        return Err(Error::Codec("relay asset does not match its token".into()));
    }
    Ok(literal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{Rng, SeedableRng};
    use serde_json::{json, Value};

    fn op(id: &str, payload: &Value) -> Op {
        Op {
            id: id.into(),
            device_id: "device".into(),
            sequence: 1,
            op_type: "apply_entity_changes".into(),
            timestamp: "2026-12-09T00:00:00.000Z".into(),
            payload_json: payload.to_string(),
        }
    }

    fn data_url(seed: u8, len: usize) -> String {
        let body: String = (0..len)
            .map(|index| (b'A' + ((index as u8).wrapping_mul(7).wrapping_add(seed)) % 26) as char)
            .collect();
        format!("data:image/png;base64,{body}")
    }

    fn all_literals(ops: &Externalized) -> HashMap<String, String> {
        ops.literals.clone().into_iter().collect()
    }

    #[test]
    fn literal_scanner_handles_escapes_unicode_and_keys() {
        let text = json!({"a\"b": "x\\\"y", "é": ["\u{1f600}", "", "\\"]}).to_string();
        let contents: Vec<&str> = string_literals(&text)
            .into_iter()
            .map(|range| &text[range])
            .collect();
        let mut expected = vec!["a\\\"b", "x\\\\\\\"y", "é", "\u{1f600}", "", "\\\\"];
        let mut sorted = contents.clone();
        sorted.sort();
        expected.sort();
        assert_eq!(sorted, expected);
    }

    #[test]
    fn large_literals_round_trip_byte_for_byte_and_small_text_stays_inline() {
        let key = SyncKey::generate();
        let image = data_url(1, MIN_ASSET_LITERAL * 3);
        let note = format!("{}\n\"quoted\" \u{1f600}\\", "long note ".repeat(2_000));
        let payload = json!({
            "entityChanges": {"version": 2, "upserts": [
                {"collection": "images", "key": "k", "value": {"dataURL": image, "bytes": 1}},
                {"collection": "images", "key": "k", "patches": [{"op": "set", "value": image}]},
            ]},
            "note": note,
            "small": "x".repeat(MIN_ASSET_LITERAL - 1),
        });
        let original = vec![op("a", &payload), op("b", &json!({"plain": true}))];
        let out = externalize(&key, &original);
        assert_eq!(out.literals.len(), 2, "duplicates share one asset");
        assert_eq!(out.externals.len(), 3);
        assert!(out.ops[0].payload_json.len() < MIN_ASSET_LITERAL * 2);
        assert!(out.ops[0]
            .payload_json
            .contains(&"x".repeat(MIN_ASSET_LITERAL - 1)));
        assert_eq!(
            out.ops[1], original[1],
            "operations without large text are untouched"
        );
        let mut restored = out.ops.clone();
        rehydrate(&mut restored, &out.externals, &all_literals(&out)).unwrap();
        assert_eq!(restored, original);
    }

    #[test]
    fn randomized_documents_restore_exactly() {
        let key = SyncKey::generate();
        let mut random = rand::rngs::StdRng::seed_from_u64(42);
        for _ in 0..40 {
            let mut values = Vec::new();
            for _ in 0..random.gen_range(1..6) {
                let len = random.gen_range(0..MIN_ASSET_LITERAL * 2);
                let text: String = (0..len)
                    .map(|_| match random.gen_range(0..20) {
                        0 => '"',
                        1 => '\\',
                        2 => '\n',
                        3 => 'é',
                        4 => '\u{1}',
                        _ => (b'a' + random.gen_range(0..26)) as char,
                    })
                    .collect();
                values.push(json!({"text": text, "n": random.gen::<f64>()}));
            }
            let ops = vec![op("x", &json!({"values": values})), op("y", &json!(values))];
            let out = externalize(&key, &ops);
            let mut restored = out.ops.clone();
            rehydrate(&mut restored, &out.externals, &all_literals(&out)).unwrap();
            assert_eq!(restored, ops);
            for op in &restored {
                serde_json::from_str::<Value>(&op.payload_json).unwrap();
            }
        }
    }

    #[test]
    fn rehydration_rejects_positions_that_are_not_removed_literals() {
        let key = SyncKey::generate();
        let ops = vec![op(
            "a",
            &json!({"image": data_url(2, MIN_ASSET_LITERAL), "b": "x"}),
        )];
        let out = externalize(&key, &ops);
        let literals = all_literals(&out);
        let mut moved = out.externals.clone();
        moved[0].offset += 1;
        assert!(rehydrate(&mut out.ops.clone(), &moved, &literals).is_err());
        let mut wrong_op = out.externals.clone();
        wrong_op[0].op = 3;
        assert!(rehydrate(&mut out.ops.clone(), &wrong_op, &literals).is_err());
        let doubled = [out.externals.clone(), out.externals.clone()].concat();
        assert!(rehydrate(&mut out.ops.clone(), &doubled, &literals).is_err());
        assert!(rehydrate(&mut out.ops.clone(), &out.externals, &HashMap::new()).is_err());
    }

    #[test]
    fn assets_are_keyed_sealed_and_verified() {
        let key = SyncKey::generate();
        let other = SyncKey::generate();
        let literal = data_url(3, MIN_ASSET_LITERAL);
        let token = asset_token(&key, &literal);
        assert_ne!(
            token,
            asset_token(&other, &literal),
            "tokens never reveal content"
        );
        let sealed = seal_asset(&key, &literal).unwrap();
        assert_eq!(open_asset(&key, &token, &sealed).unwrap(), literal);
        assert!(open_asset(&other, &token, &sealed).is_err());
        let wrong = seal_asset(&key, &data_url(4, MIN_ASSET_LITERAL)).unwrap();
        assert!(
            open_asset(&key, &token, &wrong).is_err(),
            "content must match the token"
        );
    }

    #[test]
    fn local_lookup_finds_literals_in_the_log_history_and_image_records() {
        let conn = Connection::open_in_memory().unwrap();
        crate::initialize_database(&conn).unwrap();
        let key = SyncKey::generate();
        let in_log = data_url(5, MIN_ASSET_LITERAL);
        let in_history = data_url(6, MIN_ASSET_LITERAL);
        let absent = data_url(7, MIN_ASSET_LITERAL);
        conn.execute(
            "INSERT INTO operations (id, device_id, sequence, type, timestamp, payload_json)
             VALUES ('op', 'd', 1, 't', 'ts', ?1)",
            [json!({"v": in_log}).to_string()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO history_entries (id, operation_id, device_id, sequence,
               undo_operation_json, redo_operation_json, undone, created_at_ms, updated_at_ms)
             VALUES ('h', 'op', 'd', 1, ?1, '{}', 0, 0, 0)",
            [json!({"v": in_history}).to_string()],
        )
        .unwrap();
        let wanted: HashSet<String> = [&in_log, &in_history, &absent]
            .iter()
            .map(|literal| asset_token(&key, literal))
            .collect();
        let found = find_local_literals(&conn, &key, &wanted).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[&asset_token(&key, &in_log)], in_log);
        assert_eq!(found[&asset_token(&key, &in_history)], in_history);
    }
}
