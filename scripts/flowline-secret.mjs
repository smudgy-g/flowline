import { readFileSync } from "node:fs";

const [file, name] = process.argv.slice(2);

if (!file || !name) {
  console.error("Usage: flowline-secret.mjs <file> <NAME>");
  process.exit(2);
}

let lines;

try {
  lines = readFileSync(file, "utf8").split(/\r?\n/);
} catch {
  console.error(`No secret file ${file}`);
  process.exit(1);
}

const entry = lines.find((line) => line.startsWith(`${name}=`));

if (entry === undefined) {
  console.error(`No value for ${name} in ${file}`);
  process.exit(1);
}

process.stdout.write(entry.slice(name.length + 1));
