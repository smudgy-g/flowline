import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { credentialStores, detectStore, runCommand } from "../src/credential-store.ts";

const expected = process.argv[2];
const name = "FLOWLINE_CI_PROBE";
const stores = credentialStores(`flowline-ci-${process.pid}`, name, ["api.example.com"]);
const store = await detectStore(stores, runCommand);

assert.ok(store, `No credential store found here; expected ${expected}.`);
assert.equal(store.id, expected);

const value = randomUUID();

assert.ok(await store.save(value, runCommand), `${store.id} would not store ${name}.`);

try {
  const back = await runCommand(store.lookup);

  assert.ok(back.ok, `${store.id} would not read ${name} back with \`${store.lookup.join(" ")}\`.`);
  assert.equal(back.stdout.replace(/\r?\n$/, ""), value, `${store.id} gave back something other than what was stored.`);
} finally {
  assert.ok((await runCommand(store.forget)).ok, `${store.id} would not forget ${name}.`);
}

assert.ok(!(await runCommand(store.lookup)).ok, `${store.id} still has ${name} after forgetting it.`);
console.log(`${store.id}: stored a dummy value, read it back and forgot it again.`);
