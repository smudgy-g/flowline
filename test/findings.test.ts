import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { findingsBlock, validateFindings } from "../src/findings.ts";
import { parseFindings } from "../src/rules.ts";

const finding = { severity: "high" as const, file: "src/a.ts", line: 12, description: "x" };

test("submitted findings are read back, or each problem is said in plain words", () => {
  assert.deepEqual(validateFindings(JSON.stringify({ findings: [finding] })), { findings: [finding] });
  assert.deepEqual(validateFindings('{"findings":[]}'), { findings: [] });

  const problems = (submitted: string) => {
    const checked = validateFindings(submitted);

    assert.ok("problems" in checked, `${submitted} should not be accepted`);
    return checked.problems;
  };

  assert.match(problems("not json at all")[0], /^not JSON: /);
  assert.deepEqual(problems('{"findings":"none"}'), ["findings: Invalid input: expected array, received string"]);
  assert.deepEqual(problems("{}"), ["findings: Invalid input: expected array, received undefined"]);
  assert.deepEqual(problems(JSON.stringify({ findings: [{ ...finding, severity: "blocker" }] })), [
    'findings.0.severity: Invalid option: expected one of "critical"|"high"|"medium"|"low"|"conflict"',
  ]);
  assert.deepEqual(problems(JSON.stringify({ findings: [{ severity: "low" }] })), [
    "findings.0.file: Invalid input: expected string, received undefined",
    "findings.0.line: Invalid input: expected number, received undefined",
    "findings.0.description: Invalid input: expected string, received undefined",
  ]);
  assert.deepEqual(problems(JSON.stringify({ findings: [{ ...finding, description: "" }] })), [
    "findings.0.description: Too small: expected string to have >=1 characters",
  ]);
  assert.deepEqual(problems(JSON.stringify({ findings: [{ ...finding, line: 1.5 }] })), [
    "findings.0.line: Invalid input: expected int, received number",
  ]);
});

test("the block appended to a reply is the one the lane reads back, whatever a description quotes", () => {
  const quoting = { ...finding, description: "delete the ```json block" };

  assert.deepEqual(parseFindings(`prose\n\n${findingsBlock([quoting])}`), [quoting]);
  assert.deepEqual(parseFindings(`\`\`\`json\n{"findings":[]}\n\`\`\`\n\n${findingsBlock([finding])}`), [finding], "the submitted block wins over the reviewer's own");
});

test("`submit findings` writes the accepted findings and exits non-zero on anything else", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "findings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "call.json");
  const command = fileURLToPath(new URL("../src/findings.ts", import.meta.url));

  const submit = (submitted: string, args = ["findings"], env: Record<string, string> = { FLOWLINE_FINDINGS: path }) => {
    try {
      return { code: 0, said: execFileSync(process.execPath, [command, ...args], { input: submitted, encoding: "utf8", stdio: "pipe", env: { ...process.env, ...env } }) };
    } catch (error) {
      const failed = error as { status: number; stderr: string };

      return { code: failed.status, said: failed.stderr };
    }
  };

  const accepted = submit(JSON.stringify({ findings: [finding] }));
  assert.equal(accepted.code, 0);
  assert.match(accepted.said, /Submitted 1 finding\./);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { findings: [finding] });

  const refused = submit(JSON.stringify({ findings: [{ ...finding, severity: "blocker" }] }));
  assert.equal(refused.code, 1);
  assert.match(refused.said, /These findings were not accepted:\n- findings\.0\.severity: /);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { findings: [finding] }, "a refused submission leaves the last accepted one");

  assert.equal(submit('{"findings":[]}', ["findings"], { FLOWLINE_FINDINGS: "" }).code, 2, "without a path from Flowline there is nothing to submit to");
  assert.equal(submit('{"findings":[]}', ["send"]).code, 2);

  const elsewhere = join(dir, "nested/call.json");
  assert.equal(submit('{"findings":[]}', ["findings"], { FLOWLINE_FINDINGS: elsewhere }).code, 0);
  assert.ok(existsSync(elsewhere), "the directory of the path Flowline gives is made");
});
