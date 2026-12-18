import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ADR_DRAFT, CatalogChange, TermChange } from "./rules.ts";

const line = z.string().trim().min(1);
const lines = z.array(line).default([]);

const Review = z.object({
  findings: z.array(
    z.object({
      severity: z.enum(["critical", "high", "medium", "low", "conflict"]),
      file: line,
      line: z.number().int().min(0),
      description: line,
    }),
  ),
  proposedPrs: lines,
});

const Check = z.strictObject({
  blocking: lines,
  minor: lines,
  questions: lines,
  reliedOn: lines,
  usesPrimitives: lines,
  adrs: z.array(line.regex(ADR_DRAFT, "an ADR draft starts with `# NNNN: `")).default([]),
  newPrimitives: z.array(CatalogChange).default([]),
  newTerms: z.array(TermChange).default([]),
  estimate: z.number().int().positive().optional(),
  slices: z
    .array(
      z
        .strictObject({ title: line, acceptance: z.array(line).min(1) })
        .transform((slice) => ({ ...slice, byHand: false })),
    )
    .default([]),
});

export const SUBMISSIONS = { review: Review, check: Check };
export type Section = keyof typeof SUBMISSIONS;
export type Submitted<S extends Section = Section> = z.infer<(typeof SUBMISSIONS)[S]>;

export function validateSubmission<S extends Section>(
  section: S,
  submitted: string,
): { value: Submitted<S> } | { problems: string[] } {
  let json: unknown;

  try {
    json = JSON.parse(submitted);
  } catch (error) {
    return { problems: [`not JSON: ${(error as Error).message}`] };
  }

  const read = SUBMISSIONS[section].safeParse(json);

  return read.success
    ? { value: read.data as Submitted<S> }
    : {
        problems: read.error.issues.map(
          (issue) => `${issue.path.join(".") || section}: ${issue.message}`,
        ),
      };
}

const sections = Object.keys(SUBMISSIONS) as Section[];

async function submit(section?: string) {
  const path = process.env.FLOWLINE_SUBMISSION;

  if (!section || !sections.includes(section as Section) || !path) {
    console.error(
      `Usage: node submit.js ${sections.join("|")}, with the section as JSON on stdin and FLOWLINE_SUBMISSION set. Flowline sets it for a call that submits.`,
    );
    process.exitCode = 2;
    return;
  }

  const checked = validateSubmission(section as Section, await text(process.stdin));

  if ("problems" in checked) {
    console.error(
      [`This ${section} was not accepted:`, ...checked.problems.map((p) => `- ${p}`)].join("\n"),
    );
    process.exitCode = 1;
    return;
  }

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(checked.value));
  console.log(`Submitted the ${section}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  submit(process.argv[2]).catch((error: unknown) => {
    console.error(String(error));
    process.exitCode = 1;
  });
