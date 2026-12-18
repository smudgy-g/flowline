import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { validateSubmission } from "../src/submit.ts";

const finding = { severity: "high" as const, file: "src/a.ts", line: 12, description: "x" };

const problems = (section: "review" | "check", submitted: string) => {
  const checked = validateSubmission(section, submitted);

  assert.ok("problems" in checked, `${submitted} should not be accepted`);
  return checked.problems;
};

test("a submitted review is read back, or each problem is said in plain words", () => {
  assert.deepEqual(validateSubmission("review", JSON.stringify({ findings: [finding] })), {
    value: { findings: [finding], proposedPrs: [] },
  });
  assert.deepEqual(validateSubmission("review", '{"findings":[],"proposedPrs":["A: x","B: y"]}'), {
    value: { findings: [], proposedPrs: ["A: x", "B: y"] },
  });

  assert.match(problems("review", "not json at all")[0], /^not JSON: /);
  assert.deepEqual(problems("review", '{"findings":"none"}'), [
    "findings: Invalid input: expected array, received string",
  ]);
  assert.deepEqual(problems("review", "{}"), [
    "findings: Invalid input: expected array, received undefined",
  ]);
  assert.deepEqual(problems("review", JSON.stringify({ findings: [{ ...finding, severity: "blocker" }] })), [
    'findings.0.severity: Invalid option: expected one of "critical"|"high"|"medium"|"low"|"conflict"',
  ]);
  assert.deepEqual(problems("review", JSON.stringify({ findings: [{ severity: "low" }] })), [
    "findings.0.file: Invalid input: expected string, received undefined",
    "findings.0.line: Invalid input: expected number, received undefined",
    "findings.0.description: Invalid input: expected string, received undefined",
  ]);
  assert.deepEqual(problems("review", JSON.stringify({ findings: [{ ...finding, line: 1.5 }] })), [
    "findings.0.line: Invalid input: expected int, received number",
  ]);
  assert.deepEqual(problems("review", JSON.stringify({ findings: [], proposedPrs: [""] })), [
    "proposedPrs.0: Too small: expected string to have >=1 characters",
  ]);
});

test("a submitted check keeps every entry or is refused: nothing is dropped quietly", () => {
  const entry = {
    id: "toast",
    group: "ui",
    name: "Toast",
    summary: "Short messages",
    code: ["app/toast"],
    adrs: [],
  };

  assert.deepEqual(validateSubmission("check", '{"blocking":["Which timeout?"]}'), {
    value: {
      blocking: ["Which timeout?"],
      minor: [],
      questions: [],
      reliedOn: [],
      usesPrimitives: [],
      adrs: [],
      newPrimitives: [],
      newTerms: [],
      slices: [],
    },
  });

  const whole = validateSubmission(
    "check",
    JSON.stringify({
      blocking: [],
      minor: ["name it"],
      reliedOn: ["0002"],
      adrs: ["# NNNN: Fail fast"],
      newPrimitives: [entry],
      estimate: 900,
      slices: [{ title: "Fail fast", acceptance: ["A reply in a second."] }],
    }),
  );

  assert.deepEqual("value" in whole && whole.value.slices, [
    { title: "Fail fast", acceptance: ["A reply in a second."], byHand: false },
  ]);
  assert.deepEqual("value" in whole && whole.value.newPrimitives, [{ ...entry, docs: [] }]);

  assert.deepEqual(problems("check", JSON.stringify({ adrs: ["No heading"] })), [
    "adrs.0: an ADR draft starts with `# NNNN: `",
  ]);
  assert.deepEqual(problems("check", JSON.stringify({ newPrimitives: [{ id: "no-code" }] })), [
    "newPrimitives.0: Invalid input",
  ]);
  assert.deepEqual(problems("check", JSON.stringify({ estimate: 0 })), [
    "estimate: Too small: expected number to be >0",
  ]);
  assert.deepEqual(problems("check", JSON.stringify({ slices: [{ title: "A", acceptance: [] }] })), [
    "slices.0.acceptance: Too small: expected array to have >=1 items",
  ]);
  assert.deepEqual(problems("check", JSON.stringify({ summary: "a plan" })), [
    'check: Unrecognized key: "summary"',
  ]);
});

test("`submit <section>` writes the accepted section and exits non-zero on anything else", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "submit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "call.json");
  const command = fileURLToPath(new URL("../src/submit.ts", import.meta.url));

  const submit = (submitted: string, args = ["review"], env: Record<string, string> = { FLOWLINE_SUBMISSION: path }) => {
    try {
      return { code: 0, said: execFileSync(process.execPath, [command, ...args], { input: submitted, encoding: "utf8", stdio: "pipe", env: { ...process.env, ...env } }) };
    } catch (error) {
      const failed = error as { status: number; stderr: string };

      return { code: failed.status, said: failed.stderr };
    }
  };

  const accepted = submit(JSON.stringify({ findings: [finding] }));
  assert.equal(accepted.code, 0);
  assert.match(accepted.said, /Submitted the review\./);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { findings: [finding], proposedPrs: [] });

  const refused = submit(JSON.stringify({ findings: [{ ...finding, severity: "blocker" }] }));
  assert.equal(refused.code, 1);
  assert.match(refused.said, /This review was not accepted:\n- findings\.0\.severity: /);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { findings: [finding], proposedPrs: [] }, "a refused submission leaves the last accepted one");

  const checked = submit('{"minor":["name it"]}', ["check"]);
  assert.equal(checked.code, 0);
  assert.match(checked.said, /Submitted the check\./);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).minor, ["name it"]);

  assert.equal(submit('{"findings":[]}', ["review"], { FLOWLINE_SUBMISSION: "" }).code, 2, "without a path from Flowline there is nothing to submit to");
  assert.equal(submit('{"findings":[]}', ["send"]).code, 2);

  const elsewhere = join(dir, "nested/call.json");
  assert.equal(submit('{"findings":[]}', ["review"], { FLOWLINE_SUBMISSION: elsewhere }).code, 0);
  assert.ok(existsSync(elsewhere), "the directory of the path Flowline gives is made");
});
