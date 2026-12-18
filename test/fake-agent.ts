import { validateSubmission, type Section, type Submitted } from "../src/submit.ts";

/** What a fake reply submits: its last ```json block, validated as the real `submit` command would. */
export function submittedIn<S extends Section>(
  section: S | undefined,
  reply: string,
): Submitted<S> | null {
  const block = [...reply.matchAll(/```json\s*([\s\S]*?)```/g)].at(-1)?.[1];

  if (!section || !block) return null;

  const checked = validateSubmission(section, block);
  return "problems" in checked ? null : checked.value;
}
