//! The files of the app (settings, cache, history, last-good marker) are written by the app and by the native-messaging
//! host at the same time. A write must never leave half a file, never leak a temporary file, and a damaged file must
//! never crash the app: it reads as "no file".

use linkwache_core::store::{read_json, write_atomic, write_json, Paths};
use serde::{Deserialize, Serialize};
use std::fs;
use std::sync::{Arc, Barrier};
use std::thread;

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Doc {
    n: u32,
    text: String,
}

#[test]
fn write_creates_missing_directories_and_reads_back() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("a/b/settings.json");
    write_json(&p, &Doc { n: 3, text: "ü ß 日本".into() }).unwrap();
    assert_eq!(read_json::<Doc>(&p), Some(Doc { n: 3, text: "ü ß 日本".into() }));
}

#[test]
fn overwriting_replaces_the_whole_file_and_leaves_no_temporary_file() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("history.json");
    write_atomic(&p, &vec![b'x'; 10_000]).unwrap();
    write_atomic(&p, b"{\"n\":1,\"text\":\"short\"}").unwrap();
    assert_eq!(fs::read(&p).unwrap(), b"{\"n\":1,\"text\":\"short\"}", "the shorter content must not keep a tail of the longer one");
    let names: Vec<String> = fs::read_dir(d.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, vec!["history.json".to_string()], "no .tmp file left behind: {names:?}");
}

#[cfg(unix)]
#[test]
fn files_are_private_to_the_user() {
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("settings.json");
    write_json(&p, &Doc { n: 1, text: "".into() }).unwrap();
    assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
}

#[test]
fn a_missing_empty_truncated_or_foreign_file_reads_as_none() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("x.json");
    assert_eq!(read_json::<Doc>(&p), None, "missing");
    fs::write(&p, b"").unwrap();
    assert_eq!(read_json::<Doc>(&p), None, "empty");
    fs::write(&p, b"{\"n\": 1, \"te").unwrap();
    assert_eq!(read_json::<Doc>(&p), None, "cut off");
    fs::write(&p, b"[1,2,3]").unwrap();
    assert_eq!(read_json::<Doc>(&p), None, "wrong shape");
    fs::write(&p, [0xff, 0xfe, 0x00]).unwrap();
    assert_eq!(read_json::<Doc>(&p), None, "binary");
}

#[test]
fn two_writers_at_once_never_produce_a_file_that_does_not_parse() {
    let d = tempfile::tempdir().unwrap();
    let p = Arc::new(d.path().join("cache.json"));
    write_json(&*p, &Doc { n: 0, text: "start".into() }).unwrap();
    let gate = Arc::new(Barrier::new(3));
    let mut hs = Vec::new();
    for w in 0..2u32 {
        let (p, gate) = (p.clone(), gate.clone());
        hs.push(thread::spawn(move || {
            gate.wait();
            for i in 0..80 {
                write_json(&*p, &Doc { n: w * 1000 + i, text: "y".repeat(2000 + (i as usize % 7) * 500) }).unwrap();
            }
        }));
    }
    let reader = {
        let (p, gate) = (p.clone(), gate.clone());
        thread::spawn(move || {
            gate.wait();
            for _ in 0..600 {
                assert!(read_json::<Doc>(&*p).is_some(), "a reader saw a half-written file");
            }
        })
    };
    for h in hs {
        h.join().unwrap();
    }
    reader.join().unwrap();
}

#[test]
fn all_files_live_below_the_one_app_directory() {
    let p = Paths::new("/data/app");
    for f in [p.settings(), p.cache(), p.history(), p.backup_root(), p.last_good(), p.start_attempts()] {
        assert_eq!(f.parent().unwrap(), std::path::Path::new("/data/app"), "{f:?}");
    }
    let names: std::collections::HashSet<_> = [p.settings(), p.cache(), p.history(), p.backup_root(), p.last_good(), p.start_attempts()].into_iter().collect();
    assert_eq!(names.len(), 6, "no two files share a path");
}
