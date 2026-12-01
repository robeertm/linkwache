// The release gate waits for a CI run of HEAD that is still queued or running instead of counting it as red
// (scripts/vor_auslieferung.py, wait_for_runs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const py = (code) => spawnSync("python3", ["-I", "-c", code], { encoding: "utf8", cwd: new URL("..", import.meta.url).pathname });

const PRELUDE = `
import sys, importlib.util
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("va", "scripts/vor_auslieferung.py")
va = importlib.util.module_from_spec(spec); spec.loader.exec_module(va)
def r(name, status, n=1, conclusion=None):
    return {"name": name, "event": "push", "run_number": n, "status": status, "conclusion": conclusion, "html_url": "u"}
`;

test("a running Android run is waited for until it completes", () => {
  const out = py(PRELUDE + `
polls = [[r("Android", "in_progress")], [r("Android", "completed", conclusion="success")]]
va.head_runs = lambda repo, sha: polls.pop(0)
clock = [0.0]
slept = []
res = va.wait_for_runs("o/r", "abc", [r("Android", "queued"), r("Commit identity", "completed", conclusion="success")],
                       wait_min=45, poll_s=30, now=lambda: clock[0], sleep=lambda s: (slept.append(s), clock.__setitem__(0, clock[0] + s)))
print(res[0]["status"], len(slept))
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /completed 2/);
});

test("finished runs are not waited for", () => {
  const out = py(PRELUDE + `
va.head_runs = lambda repo, sha: (_ for _ in ()).throw(AssertionError("must not poll"))
res = va.wait_for_runs("o/r", "abc", [r("Android", "completed", conclusion="failure")], now=lambda: 0.0, sleep=lambda s: None)
print(res[0]["conclusion"])
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /failure/);
});

test("the deadline only guards against a run that never finishes", () => {
  const out = py(PRELUDE + `
va.head_runs = lambda repo, sha: [r("Android", "in_progress")]
clock = [0.0]
n = [0]
def sleep(s):
    n[0] += 1; clock[0] += s
res = va.wait_for_runs("o/r", "abc", [r("Android", "in_progress")], wait_min=1, poll_s=30, now=lambda: clock[0], sleep=sleep)
print(res[0]["status"], n[0])
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /in_progress 2/);
});

test("a workflow not triggered by HEAD is not waited for", () => {
  const out = py(PRELUDE + `
print(len(va.unfinished([r("Desktop", "completed", conclusion="success")])), len(va.unfinished([])))
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /0 0/);
});

// Runner capacity ("The job was not acquired by Runner") is infrastructure, not a red test: the gate re-runs the failed
// jobs itself (gh run rerun --failed) and reads the real result; if GitHub keeps refusing it waits instead of going red.
const INFRA = PRELUDE + `
def job(c, steps=0, runner=1):
    return {"conclusion": c, "steps": [{"n": i} for i in range(steps)], "runner_id": runner}
NOT_ACQUIRED = job("failure", 0, 0)
BUILD_RED = job("failure", 5, 7)
def desk(status="completed", conclusion="failure", attempt=1):
    return {"id": 9, "name": "Desktop", "event": "push", "run_number": 3, "status": status, "conclusion": conclusion,
            "html_url": "u", "run_attempt": attempt}
clock = [0.0]
def now(): return clock[0]
def sleep(s): clock[0] += s
`;

test("a job that never got a runner is infrastructure, a failed build is not", () => {
  const out = py(INFRA + `
va.jobs_of = lambda repo, rid: [job("success", 5, 7), NOT_ACQUIRED]
a = va.infra_run("o/r", desk())
va.jobs_of = lambda repo, rid: [NOT_ACQUIRED, BUILD_RED]
b = va.infra_run("o/r", desk())
va.jobs_of = lambda repo, rid: [BUILD_RED]
c = va.infra_run("o/r", desk())
va.jobs_of = lambda repo, rid: [job("cancelled", 0, 0)]
d = va.infra_run("o/r", desk(conclusion="cancelled"))
e = va.infra_run("o/r", desk(conclusion="success"))
print(a, b, c, d, e)
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /True False False True False/);
});

test("not acquired -> the gate asks again by itself and the real (green) result counts", () => {
  const out = py(INFRA + `
reruns = []
state = {"attempt": 1}
va.jobs_of = lambda repo, rid: [NOT_ACQUIRED] if state["attempt"] == 1 else [job("success", 5, 7)]
def rerun(repo, rid):
    reruns.append(rid); state["attempt"] = 2; return True
va.rerun_failed = rerun
va.get_run = lambda repo, rid: desk("completed", "success", 2)
x, still = va.heal_infra("o/r", desk(), tries=3, wait_min=90, pause_s=300, poll_s=30, now=now, sleep=sleep)
print(x["conclusion"], still, len(reruns))
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /success False 1/);
});

test("a red build after the re-run stays red (not infrastructure)", () => {
  const out = py(INFRA + `
state = {"attempt": 1}
va.jobs_of = lambda repo, rid: [NOT_ACQUIRED] if state["attempt"] == 1 else [BUILD_RED]
def rerun(repo, rid):
    state["attempt"] = 2; return True
va.rerun_failed = rerun
va.get_run = lambda repo, rid: desk("completed", "failure", 2)
x, still = va.heal_infra("o/r", desk(), tries=3, wait_min=90, pause_s=300, poll_s=30, now=now, sleep=sleep)
print(x["conclusion"], still)
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /failure False/);
});

test("GitHub keeps refusing a runner: three tries with growing pauses, then waiting (not red)", () => {
  const out = py(INFRA + `
reruns = []
va.jobs_of = lambda repo, rid: [NOT_ACQUIRED]
def rerun(repo, rid):
    reruns.append(clock[0]); return False
va.rerun_failed = rerun
x, still = va.heal_infra("o/r", desk(), tries=3, wait_min=90, pause_s=300, poll_s=30, now=now, sleep=sleep)
print(still, len(reruns), reruns)
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /True 3 \[0\.0, 600\.0, 1500\.0\]/);
});

test("the gate ends in WAITING_INFRASTRUCTURE (exit 3) when only the runner is missing", () => {
  const out = py(INFRA + `
va.INFRA_TRIES = 1
import io, contextlib
va.run = lambda cmd, **kw: type("R", (), {"returncode": 0, "stdout": "abcdef0123", "stderr": ""})()
va.head_runs = lambda repo, sha: [dict(desk(), event="push")] + [
    dict(r(n, "completed", 1, "success")) for n in ("Android", "Commit identity")]
va.jobs_of = lambda repo, rid: [NOT_ACQUIRED]
va.rerun_failed = lambda repo, rid: False
va.time.sleep = lambda s: None
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    good, infra = va.ci("o/r")
print(good, infra)
print("WAIT" in buf.getvalue(), "RED" in buf.getvalue())
`);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /False True\nTrue False/);
});
