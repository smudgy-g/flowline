// `submit findings`: the schema a reviewer's findings must match, and the command it submits them with in the
// sandbox (`node <install>/dist/findings.js findings`, the findings as JSON on stdin, written to FLOWLINE_FINDINGS).
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Finding } from "./rules.ts";

const Submission = z.object({
  findings: z.array(
    z.object({
      severity: z.enum(["critical", "high", "medium", "low", "conflict"]),
      file: z.string().min(1),
      line: z.number().int().min(0),
      description: z.string().min(1),
    }),
  ),
});

export function validateFindings(
  submitted: string,
): { findings: Finding[] } | { problems: string[] } {
  let json: unknown;

  try {
    json = JSON.parse(submitted);
  } catch (error) {
    return { problems: [`not JSON: ${(error as Error).message}`] };
  }

  const read = Submission.safeParse(json);

  return read.success
    ? { findings: read.data.findings }
    : {
        problems: read.error.issues.map(
          (issue) => `${issue.path.join(".") || "findings"}: ${issue.message}`,
        ),
      };
}

export const findingsBlock = (findings: Finding[]) =>
  `\`\`\`json\n${JSON.stringify({ findings }).replaceAll("`", "\\u0060")}\n\`\`\``;

async function submit(command?: string) {
  const path = process.env.FLOWLINE_FINDINGS;

  if (command !== "findings" || !path) {
    console.error(
      "Usage: node findings.js findings, with the findings as JSON on stdin and FLOWLINE_FINDINGS set. Flowline sets it for a review call.",
    );
    process.exitCode = 2;
    return;
  }

  const checked = validateFindings(await text(process.stdin));

  if ("problems" in checked) {
    console.error(
      ["These findings were not accepted:", ...checked.problems.map((p) => `- ${p}`)].join("\n"),
    );
    process.exitCode = 1;
    return;
  }

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(checked));
  console.log(`Submitted ${checked.findings.length} finding${checked.findings.length === 1 ? "" : "s"}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  submit(process.argv[2]).catch((error: unknown) => {
    console.error(String(error));
    process.exitCode = 1;
  });
