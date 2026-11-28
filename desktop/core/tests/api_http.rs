//! The HTTP client of the desktop app against a scripted local server: what is sent (path, headers, body),
//! and how every kind of answer or failure is named. A wrong name here changes what the user sees ("could not
//! be checked: <reason>") and whether the reserve server is tried (docs/FALLBACK.md), so each branch is pinned.

use linkwache_core::api::{ApiError, Backend, CheckApi, HttpApi, Request};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

enum Step {
    /// Raw HTTP response sent after the request was read.
    Reply(String),
    /// Read the request, then say nothing for this long (a server that hangs).
    Hang(Duration),
}

struct Mock {
    url: String,
    seen: Arc<Mutex<Vec<String>>>,
}

fn http(status: &str, ctype: &str, body: &str) -> Step {
    Step::Reply(format!("HTTP/1.1 {status}\r\ncontent-type: {ctype}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()))
}
fn json_reply(status: &str, v: Value) -> Step {
    http(status, "application/json", &v.to_string())
}

fn read_request(s: &mut TcpStream) -> String {
    s.set_read_timeout(Some(Duration::from_secs(5))).ok();
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        let n = s.read(&mut chunk).unwrap_or(0);
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..pos]).to_ascii_lowercase();
            let len = head
                .lines()
                .find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                .unwrap_or(0);
            if buf.len() >= pos + 4 + len {
                break;
            }
        }
    }
    String::from_utf8_lossy(&buf).to_string()
}

/// One connection per step, in order. The listener is dropped after the last step.
fn serve(steps: Vec<Step>) -> Mock {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    thread::spawn(move || {
        for step in steps {
            let Ok((mut s, _)) = listener.accept() else { return };
            let req = read_request(&mut s);
            log.lock().unwrap().push(req);
            match step {
                Step::Reply(raw) => {
                    s.write_all(raw.as_bytes()).ok();
                }
                Step::Hang(d) => thread::sleep(d),
            }
        }
    });
    Mock { url, seen }
}

fn api(server: &str) -> HttpApi {
    HttpApi::new(server, "0123456789abcdef0123456789abcdef", "9.9.9", Duration::from_secs(3))
}
fn req() -> Request {
    Request { url: "https://shop.example/a".into(), lang: "de".into(), scope: "url".into() }
}
const V1: fn() -> Value = || json!({ "api": 1, "stufe": "gelb", "findings": [{ "key": "tld", "stufe": "gelb" }], "server": "0.8.9" });

#[test]
fn a_check_is_a_json_post_to_v1_check_with_install_id_and_client_headers() {
    let m = serve(vec![json_reply("200 OK", V1())]);
    let r = api(&format!("{}/", m.url)).check(&req()).expect("v1 answer");
    assert_eq!(r["stufe"], "gelb");
    let seen = m.seen.lock().unwrap();
    let text = seen[0].to_ascii_lowercase();
    assert!(text.starts_with("post /api/v1/check http/1.1"), "trailing slash of the address is dropped: {text}");
    assert!(text.contains("x-linkwache-install: 0123456789abcdef0123456789abcdef"));
    assert!(text.contains("x-linkwache-client: desktop/9.9.9"));
    assert!(text.contains("content-type: application/json"));
    assert!(text.contains("user-agent: linkwache-desktop/9.9.9"));
    let body: Value = serde_json::from_str(seen[0].split("\r\n\r\n").nth(1).unwrap()).unwrap();
    assert_eq!(body, json!({ "url": "https://shop.example/a", "lang": "de", "scope": "url" }));
}

#[test]
fn an_answer_that_is_not_a_v1_answer_is_refused_even_with_status_200() {
    for bad in [json!({ "stufe": "gruen" }), json!({ "api": 2, "stufe": "gruen" }), json!({ "api": 1, "stufe": "sicher" }), json!({ "api": 1 }), json!([])] {
        let m = serve(vec![json_reply("200 OK", bad.clone())]);
        let e = api(&m.url).check(&req()).unwrap_err();
        assert!(matches!(e, ApiError::BadResponse(_)), "{bad} must not count as an answer, got {e:?}");
        assert_eq!(e.reason(), "server");
        assert!(e.failover_worthy(), "a 200 that is no v1 answer is worth a try on the reserve");
    }
    // a 200 page that is not JSON at all (captive portal, proxy)
    let m = serve(vec![http("200 OK", "text/html", "<html>Please log in</html>")]);
    assert!(matches!(api(&m.url).check(&req()).unwrap_err(), ApiError::BadResponse(_)));
}

#[test]
fn error_statuses_keep_the_servers_own_words_and_get_the_right_reason() {
    let m = serve(vec![json_reply("429 Too Many Requests", json!({ "error": "err.rate" }))]);
    let e = api(&m.url).check(&req()).unwrap_err();
    assert_eq!(e, ApiError::Status(429, "err.rate".into()));
    assert_eq!(e.reason(), "rate");
    assert!(!e.failover_worthy(), "the rate limit is the server's own answer, the reserve would say the same");

    let m = serve(vec![http("429 Too Many Requests", "text/html", "slow down")]);
    let e = api(&m.url).check(&req()).unwrap_err();
    assert_eq!(e, ApiError::Status(429, String::new()), "a non-JSON 429 is still the rate limit");
    assert_eq!(e.reason(), "rate");

    let m = serve(vec![json_reply("400 Bad Request", json!({ "error": "err.install" }))]);
    let e = api(&m.url).check(&req()).unwrap_err();
    assert_eq!(e, ApiError::Status(400, "err.install".into()));
    assert!(!e.failover_worthy());

    let m = serve(vec![json_reply("403 Forbidden", json!({ "error": "err.origin" }))]);
    assert!(!api(&m.url).check(&req()).unwrap_err().failover_worthy());

    let m = serve(vec![json_reply("503 Service Unavailable", json!({ "error": "err.busy" }))]);
    let e = api(&m.url).check(&req()).unwrap_err();
    assert_eq!(e, ApiError::Status(503, "err.busy".into()));
    assert_eq!(e.reason(), "server");
    assert!(e.failover_worthy(), "5xx: try the reserve");
}

#[test]
fn a_gateway_error_page_is_not_mistaken_for_the_servers_answer() {
    let m = serve(vec![http("502 Bad Gateway", "text/html", "<html>bad gateway</html>")]);
    let e = api(&m.url).check(&req()).unwrap_err();
    assert_eq!(e, ApiError::BadBody(502));
    assert_eq!(e.reason(), "server");
    assert!(e.failover_worthy());
    // a 4xx that is not JSON (a proxy) is also not the server's word
    let m = serve(vec![http("404 Not Found", "text/html", "nope")]);
    let e = api(&m.url).check(&req()).unwrap_err();
    assert_eq!(e, ApiError::BadBody(404));
    assert!(e.failover_worthy());
}

#[test]
fn redirects_are_never_followed_and_never_count_as_an_answer() {
    // the redirect target would even answer with a valid v1 answer: it must not be asked at all
    let target = serve(vec![json_reply("200 OK", V1())]);
    let m = serve(vec![Step::Reply(format!("HTTP/1.1 302 Found\r\nlocation: {}/api/v1/check\r\ncontent-length: 0\r\nconnection: close\r\n\r\n", target.url))]);
    let e = api(&m.url).check(&req()).unwrap_err();
    assert!(matches!(e, ApiError::BadResponse(_) | ApiError::BadBody(302)), "got {e:?}");
    assert!(e.failover_worthy());
    thread::sleep(Duration::from_millis(200));
    assert!(target.seen.lock().unwrap().is_empty(), "the redirect target was contacted");
}

#[test]
fn a_server_that_does_not_answer_in_time_is_a_timeout_and_the_call_returns_in_time() {
    let m = serve(vec![Step::Hang(Duration::from_secs(5))]);
    let started = Instant::now();
    let e = api(&m.url).check_within(&req(), Duration::from_millis(400)).unwrap_err();
    assert_eq!(e, ApiError::Timeout);
    assert_eq!(e.reason(), "timeout");
    assert!(e.failover_worthy());
    assert!(started.elapsed() < Duration::from_secs(3), "the time limit given to the call is the one that counts, took {:?}", started.elapsed());
}

#[test]
fn nothing_listening_is_a_network_error_and_no_address_is_its_own_case() {
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port(); // free, nobody listens afterwards
    let e = api(&format!("http://127.0.0.1:{port}")).check(&req()).unwrap_err();
    assert!(matches!(e, ApiError::Network(_)), "got {e:?}");
    assert_eq!(e.reason(), "network");
    assert!(e.failover_worthy());

    let e = api("").check(&req()).unwrap_err();
    assert_eq!(e, ApiError::NoServer);
    assert_eq!(e.reason(), "noserver");
    assert!(!e.failover_worthy(), "without an address there is nothing to fail over from");
    assert_eq!(api("").health().unwrap_err(), ApiError::NoServer);
}

#[test]
fn health_reads_the_json_and_healthy_needs_status_200_and_ok_true() {
    let m = serve(vec![json_reply("200 OK", json!({ "ok": true, "version": "0.8.9", "api": [1] }))]);
    let h = api(&m.url).health().unwrap();
    assert_eq!(h["version"], "0.8.9");
    assert!(m.seen.lock().unwrap()[0].starts_with("GET /api/health "));

    let ok = serve(vec![json_reply("200 OK", json!({ "ok": true }))]);
    assert!(api(&ok.url).healthy());
    let not_ok = serve(vec![json_reply("200 OK", json!({ "ok": false }))]);
    assert!(!api(&not_ok.url).healthy());
    let no_field = serve(vec![json_reply("200 OK", json!({ "version": "1" }))]);
    assert!(!api(&no_field.url).healthy());
    let down = serve(vec![json_reply("503 Service Unavailable", json!({ "ok": true }))]);
    assert!(!api(&down.url).healthy(), "an error status is never healthy, whatever the body says");
    let created = serve(vec![json_reply("201 Created", json!({ "ok": true }))]);
    assert!(!api(&created.url).healthy(), "only 200 counts");
    let junk = serve(vec![http("200 OK", "text/html", "<html></html>")]);
    assert!(!api(&junk.url).healthy());
    assert!(!api("").healthy());
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    assert!(!api(&format!("http://127.0.0.1:{port}")).healthy());

    let m = serve(vec![http("200 OK", "text/html", "not json")]);
    assert!(matches!(api(&m.url).health().unwrap_err(), ApiError::BadResponse(_)));
}

#[test]
fn reasons_and_failover_choice_cover_every_error() {
    use ApiError::*;
    let table: Vec<(ApiError, &str, bool)> = vec![
        (NoServer, "noserver", false),
        (Timeout, "timeout", true),
        (Network("x".into()), "network", true),
        (Status(429, "".into()), "rate", false),
        (Status(400, "err.install".into()), "server", false),
        (Status(413, "".into()), "server", false),
        (Status(499, "".into()), "server", false),
        (Status(500, "".into()), "server", true),
        (BadResponse("x".into()), "server", true),
        (BadBody(502), "server", true),
    ];
    for (e, reason, fo) in table {
        assert_eq!(e.reason(), reason, "{e:?}");
        assert_eq!(e.failover_worthy(), fo, "{e:?}");
    }
}
