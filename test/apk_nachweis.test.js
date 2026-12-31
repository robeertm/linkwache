// A network error while the published APK is checked means "not measurable", never "invalid"
// (scripts/apk_nachweis.py), and the release gate is not green then (scripts/vor_auslieferung.py).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const py = (code) => spawnSync("python3", ["-I", "-B", "-c", PRELUDE + code], { encoding: "utf8", cwd: new URL("..", import.meta.url).pathname });

// gh is replaced by a fake: nothing here touches the network or a release.
const PRELUDE = `
import hashlib, importlib.util, json, os, subprocess, sys
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
m = load("an", "scripts/apk_nachweis.py")
slept = []
m.time.sleep = slept.append
RESET = 'Get "https://assets.example.test/a?sig=SECRETSIG": read tcp 192.0.2.1:5->192.0.2.2:443: read: connection reset by peer'
APK = b"not really an apk"
DIGEST = hashlib.sha256(APK).hexdigest()
done = lambda rc=0, out="", err="": subprocess.CompletedProcess([], rc, out, err)
calls = {"api": 0, "download": 0, "other": 0}

def fake(api_error=None, download_error=None, failures=99, cert=m.EXPECTED_CERT, version="1.2.3"):
    def sh(cmd, **kw):
        if cmd[:2] == ["gh", "api"]:
            calls["api"] += 1
            if api_error and calls["api"] <= failures:
                return done(1, err=api_error)
            rel = {"tag_name": "v1.2.3", "assets": [{"name": "Linkwache-android-1.2.3.apk", "size": len(APK), "digest": "sha256:" + DIGEST}]}
            return done(out=json.dumps(rel))
        if cmd[:3] == ["gh", "release", "download"]:
            calls["download"] += 1
            if download_error and calls["download"] <= failures:
                return done(1, err=download_error)
            d = cmd[cmd.index("-D") + 1]
            open(os.path.join(d, "Linkwache-android-1.2.3.apk"), "wb").write(APK)
            open(os.path.join(d, "SHA256SUMS.txt"), "w").write(DIGEST + "  Linkwache-android-1.2.3.apk\\n")
            return done()
        calls["other"] += 1
        return done(out="Signer #1 certificate SHA-256 digest: " + cert)
    m.sh = sh
    m.manifest_attrs = lambda apk: {"versionName": version, "versionCode": m.version_code(version)}

def run(*args):
    sys.argv = ["apk_nachweis.py", *args, "--repo", "o/r"]
    try:
        m.main()
    except SystemExit as e:
        print("exit", e.code)

def no_repair(*a, **kw):
    raise AssertionError("publish-apk.sh must not run")
`;

const ok = (out) => {
  assert.equal(out.status, 0, out.stderr);
  return out.stdout;
};

test("a download that keeps breaking is retried three times and is not measurable", () => {
  const out = ok(py(`
fake(download_error=RESET)
run("verify", "v1.2.3")
print(calls["download"], len(slept), calls["other"])
`));
  assert.match(out, /APK_NACHWEIS: NOT_MEASURABLE\nexit 3\n4 3 0/);
  assert.match(out, /connection reset by peer/);
  assert.doesNotMatch(out, /RED|SECRETSIG/);
});

test("the watcher does not call an unmeasured APK invalid and does not try to repair it", () => {
  const out = ok(py(`
fake(download_error=RESET)
m.subprocess.run = no_repair
run("heal", "v1.2.3")
`));
  assert.match(out, /not measurable/);
  assert.match(out, /exit 3/);
  assert.doesNotMatch(out, /needs a human|RED/);
});

test("an unreachable release list is not measurable, without a traceback", () => {
  const out = ok(py(`
fake(api_error='Get "https://api.github.com/x": dial tcp 192.0.2.2:443: i/o timeout')
run("heal", "recent")
run("verify", "latest")
print(calls["api"])
`));
  assert.match(out, /exit 3[\s\S]*APK_NACHWEIS: NOT_MEASURABLE\nexit 3\n8/);
});

test("a short interruption is retried and the release is green", () => {
  const out = ok(py(`
fake(api_error='Get "https://api.github.com/x": unexpected EOF', download_error=RESET, failures=2)
run("verify", "v1.2.3")
`));
  assert.match(out, /APK_NACHWEIS: GREEN\nexit 0/);
});

test("a wrong certificate or version stays invalid, also after a retried download", () => {
  for (const [args, red] of [["cert='ab' * 32", /RED signed with the published certificate/], ["version='1.2.2'", /RED versionName/]]) {
    const out = ok(py(`
fake(${args}, download_error=RESET, failures=1)
run("verify", "v1.2.3")
calls["download"] = 0
run("heal", "v1.2.3")
`));
    assert.match(out, red);
    assert.match(out, /APK_NACHWEIS: RED\nexit 1/);
    assert.match(out, /exists but is not valid — not overwritten, needs a human\nexit 1/);
    assert.doesNotMatch(out, /not measurable/);
  }
});

test("an answer from GitHub that is not a network error is not retried", () => {
  const out = ok(py(`
fake(api_error="gh: Not Found (HTTP 404)")
run("verify", "v1.2.3")
print(calls["api"], len(slept))
`));
  assert.match(out, /APK_NACHWEIS: RED\nexit 1\n1 0/);
});

test("the release gate is not green while the APK is not measurable", () => {
  const out = ok(py(`
va = load("va", "scripts/vor_auslieferung.py")
va.run = lambda cmd, **kw: done(3, "  ??  release v1.2.3 — not measurable (network): reset\\nAPK_NACHWEIS: NOT_MEASURABLE\\n")
print(va.apk_of_latest("o/r"))
print(va.verdict(True, True))
print(va.verdict(False, True))
`));
  assert.match(out, /WAIT latest release[^\n]*not measurable[^\n]*\nNone\n/);
  assert.match(out, /VOR_AUSLIEFERUNG: WAITING_INFRASTRUCTURE\n3\nVOR_AUSLIEFERUNG: RED\n1\n/);
  assert.doesNotMatch(out, /GREEN/);
});
