// A stack: a bigger feature built as several PRs on one branch, shipped to the base branch as one.
//
//   intake → design (driver writes, human approves) → setup (stack branch, sub-issues) → members → draft PR to the base branch
//
// Each member is a normal fast-lane run whose base is the stack branch. A "(by hand)" member waits for the human's
// "done". The members step waits while a member runs; cleaning up the member's merged card continues it (board.ts).
// Every step is idempotent, so a retry or a resume re-runs it from the saved state.
//
// After the last member, the final check (README.md, The acceptance adapter) runs the stack's acceptance on the finished
// stack branch: the adapter, every merged check and, at `full`, the stack's own check of the whole's criteria (written
// by the tester and approved with the design). A failure waits for the human: Add a fix PR appends a member scoped to it.
//
// ponytail: the base branch is not merged into the stack branch between members (Swamp's sync_stack), so the final
// check judges the stack on the base commit it is built on (inputs and merged checks from there). Conflicts with the
// base branch show on the stack PR. Add a sync step before each member if the base branch moves under long stacks.
import { createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { config } from "./config.ts";
import { ItemId } from "./tracker.ts";
import {
  describeReviews,
  guardedStep,
  runReviewers,
  type Reviews,
} from "./fast-lane.ts";
import {
  ACCEPTANCE_NOTES,
  acceptanceLevel,
  checkHash,
  checkSummary,
  designReviewPrompt,
  finalNote,
  ItemCheck,
  memberIssue,
  parseTester,
  parseWorkItem,
  testerPrompt,
  TRIAL_NOTES,
  trialOf,
  requireReported,
  type UatReport,
  memberOf,
  membersText,
  notReadyComment,
  parseStack,
  readiness,
  workItemName,
  DESIGN_REVIEWERS,
  StackMember,
  prBody,
  type MemberPr,
  type Issue,
} from "./rules.ts";

/** The stack's side effects. ops.ts has the real ones; `members` starts and finds fast-lane runs (runs.ts). */
export type StackOps = {
  /** As the fast lane's: a pause stops the stack before its next step. */
  paused(runId: string): Promise<boolean>;
  readIssue(number: string): Promise<Issue>;
  /** As the fast lane's: the stack issue is this factory's. */
  claim(number: string): Promise<void>;
  commentOnIssue(number: string, text: string): Promise<void>;
  /** Creates `branch` on GitHub from the remote base branch, unless it exists. */
  createStackBranch(branch: string): Promise<void>;
  /**
   * Creates an issue and links it as the parent's sub-issue: the last one, or right after the sub-issue `after`.
   * Returns its id.
   */
  createSubIssue(
    parent: string,
    title: string,
    body: string,
    after?: string,
  ): Promise<string>;
  retitleIssue(number: string, title: string): Promise<void>;
  /** Replaces one form section (`### <name>`) of an issue's body. */
  updateIssueSection(number: string, name: string, text: string): Promise<void>;
  /** Runs read-only reviews in a fresh checkout of the remote base branch, in the stack's (`name`) review sandbox; both removed afterwards. */
  withReviewCheckout<T>(
    name: string,
    work: (call: (prompt: string) => Promise<string>) => Promise<T>,
  ): Promise<T>;
  /** The PRs a member was split into at its plan approval (fast-lane `recordSplit`), beyond its own; [] if none. */
  splitOf(branch: string, member: string): Promise<Array<StackMember | string>>;
  issueOpen(number: string): Promise<boolean>;
  closeIssue(number: string, comment: string): Promise<void>;
  memberPr(branch: string, member: string): Promise<Omit<MemberPr, "title"> | null>;
  prTemplate(): Promise<string>;
  openStackPr(branch: string, title: string, body: string): Promise<string>;
  /** Adds an entry to the stack's written history (members read it). */
  record(branch: string, title: string, body?: string): Promise<void>;
  /** Saves the approved design beside the stack's history. */
  saveDesign(branch: string, design: string): Promise<void>;
  /**
   * As the fast lane's, on the base branch: the tester writes the stack's own check (`name`: the stack branch without
   * `stack/`), stored outside every worktree. Its reply and the check's files.
   */
  writeCheck(
    name: string,
    prompt: string,
    revise?: boolean,
  ): Promise<{ reply: string; files: Record<string, string> }>;
  /** Replaces the stored check's files: the developer's own edit. */
  saveCheck(name: string, files: Record<string, string>): Promise<void>;
  /** The stored check tried offline on the base branch's tip: its verdict. */
  trialCheck(name: string): Promise<UatReport>;
  /** The regression suite at the base commit the stack branch is built on, and that commit (the acceptance inputs). */
  mergedChecks(
    branch: string,
  ): Promise<{ baseline: string; checks: Record<string, Record<string, string>> }>;
  /** The final check: acceptance of the stack branch's tip, with the stack's own check (`check`, its hash) and `regression`. */
  finalUat(
    branch: string,
    baseline: string,
    check: string | undefined,
    regression: Record<string, Record<string, string>>,
  ): Promise<{ run: string; report: UatReport }>;
  /**
   * On delivery: the stack's approved check (`hash`) committed on the branch at `at` (the commit the final check
   * passed) under CHECKS_PATH, with `covers`: the files the whole stack changed, plus `covers`. Pushes; the new head.
   */
  commitCheck(branch: string, at: string, hash: string, covers: string[]): Promise<string>;
};
export type Members = {
  start(issue: string, base: string): Promise<unknown>;
  has(issue: string): Promise<boolean>;
};

export const StackState = z.object({
  issue: z.any().optional(),
  branch: z.string(),
  members: z.array(StackMember),
  design: z.string(),
  current: z.number(),
  prUrl: z.string(),
  /** From the stack form; every member runs in it. Older stacks have none: fast. */
  lane: z.enum(["fast", "standard"]).optional(),
  /** Members whose split has been put into `members`, so a restart never inserts it twice. */
  splitDone: z.array(z.string()).optional(),
  /** An item split into this stack at its plan approval: the plan approved with the split, which is the design. */
  splitPlan: z.string().optional(),
  /** The stack's own check (acceptance `full`): the whole's criteria, approved with the design (or the split's plan). */
  check: ItemCheck.optional(),
  /** The last final check of the finished stack branch: its verdict, and the merged checks it ran. */
  final: z
    .object({
      commit: z.string(),
      pass: z.boolean(),
      detail: z.string(),
      checks: z.record(z.string(), z.string()).optional(),
      regression: z.array(z.string()),
      own: z.boolean(),
      run: z.string(),
    })
    .optional(),
  /** The commit adding the stack's check to the regression suite, on delivery. */
  checkCommit: z.string().optional(),
});
export type StackState = z.infer<typeof StackState>;
export const initialStackState = (): StackState => ({
  branch: "",
  members: [],
  design: "",
  current: 0,
  prUrl: "",
});

const StackResume = z.object({
  retry: z.boolean().optional(),
  design: z.string().optional(),
  approve: z.boolean().optional(),
  reject: z.string().optional(),
  /** With approve: take the design reviewers' proposed PR list instead of the current one. */
  useProposed: z.boolean().optional(),
  /** With reject at the design approval: `tester` sends back the stack's check only. */
  to: z.string().optional(),
  /** The developer's own edit of the stack's check: its files, path → text. */
  checkFiles: z.record(z.string(), z.string()).optional(),
  /** After a failed final check: append a member scoped to the failure, with `note`. */
  fixPr: z.boolean().optional(),
  note: z.string().optional(),
});

const schemas = { state: StackState, resume: StackResume };

const Step = z.object({});

export function createStack(ops: StackOps, members: Members) {
  const laneStep: typeof guardedStep = (id, i, o, run, schemas) =>
    guardedStep(id, i, o, run, schemas, ops.paused);

  const levelOf = (state: StackState) =>
    acceptanceLevel(config.acceptance, state.lane ?? "fast", (state.issue as Issue).body);

  /** The stack's check is stored and run under the branch's name, as an item's is under its own. */
  const nameOf = (state: StackState) => state.branch.replace(/^stack\//, "");

  /** The tester writes (with `note`, revises) the stack's check from the stack item alone, or `files` is the developer's edit; then it is tried on the base branch, where it must fail. */
  const writeCheck = async (
    state: StackState,
    title: string,
    note = "",
    files?: Record<string, string>,
  ): Promise<ItemCheck> => {
    const name = nameOf(state);
    let said: Pick<ItemCheck, "assertions" | "assumptions" | "covers"> = state.check ?? { assertions: [], assumptions: [] };

    if (files) await ops.saveCheck(name, files);
    else {
      const wrote = await ops.writeCheck(name, testerPrompt(state.issue as Issue, note), !!note);
      files = wrote.files;
      said = parseTester(wrote.reply);
    }

    const verdict = await ops.trialCheck(name).catch((error: Error) => error);

    const check = {
      hash: checkHash(files),
      assertions: said.assertions,
      assumptions: said.assumptions,
      ...(said.covers?.length && { covers: said.covers }),
      ...trialOf(verdict, name),
    };

    await ops.record(
      state.branch,
      `${title}: it ${TRIAL_NOTES[check.trial]}`,
      checkSummary(check),
    );
    return check;
  };

  const intake = laneStep(
    "stack-intake",
    z.object({ issue: ItemId }),
    Step,
    async ({ inputData, state, setState }) => {
      const issue = await ops.readIssue(inputData.issue);
      await ops.claim(issue.number);
      const missing = readiness(issue);

      if (missing.length) {
        const comment = notReadyComment(missing);

        // Retry runs intake again: comment only when what is missing has changed.
        if (issue.comments.at(-1)?.trim() !== comment.trim())
          await ops.commentOnIssue(issue.number, comment);

        throw new Error(`Not ready: ${missing.join("; ")}`);
      }

      const { members: list, lane } = parseStack(issue.body);

      await setState({
        ...state,
        issue,
        lane: lane === "standard" ? "standard" : "fast",
        branch: `stack/${workItemName(issue)}`,
        members: state.members.length ? state.members : list,
      });
      return {};
    },
    schemas,
  );

  const design = laneStep(
    "design",
    Step,
    Step,
    async ({ state, setState, resumeData, suspendData, suspend }) => {
      if (state.design) return {};

      // A split item: its plan and split were approved together, so they are the design; each member plans on.
      if (state.splitPlan) {
        await ops.saveDesign(state.branch, state.splitPlan);
        await ops.record(
          state.branch,
          "The plan approved with the split is the design",
          state.splitPlan,
        );

        if (state.check)
          await ops.record(
            state.branch,
            "The check approved with the split is the stack's own, run in its final check",
            checkSummary(state.check),
          );

        await setState({ ...state, design: state.splitPlan });
        return {};
      }

      const atApproval = suspendData?.kind === "design-approval";

      // The stack's check alone, sent back to the tester or edited by the developer: the design waits as it was.
      if (atApproval && state.check && (resumeData?.checkFiles || (resumeData?.reject && resumeData.to === "tester"))) {
        if (resumeData.reject)
          await ops.record(state.branch, "You sent the stack's check back to the tester", resumeData.reject);

        state = {
          ...state,
          check: resumeData.checkFiles
            ? await writeCheck(state, "You edited the stack's check", "", resumeData.checkFiles)
            : await writeCheck(state, "The tester revised the stack's check", resumeData.reject),
        };
        await setState(state);
        return suspend({ ...suspendData });
      }

      if (resumeData?.approve && atApproval) {
        const approved = suspendData.design as string;
        const proposed = (suspendData.proposed ?? []) as StackMember[];

        // A proposed PR keeps the sections of the member with its title.
        const members =
          resumeData.useProposed && proposed.length
            ? proposed.map((p) => ({
                ...state.members.find((m) => m.title === p.title),
                ...p,
              }))
            : state.members;

        if (members !== state.members) {
          await ops.updateIssueSection(
            (state.issue as Issue).number,
            "PRs in order",
            membersText(members),
          );
          await ops.record(
            state.branch,
            "You approved the proposed PR list",
            membersText(members),
          );
        }

        await ops.saveDesign(state.branch, approved);
        await ops.record(state.branch, "You approved the design", approved);

        // At `full` the stack's check is approved with the design: one card. Members read its summary in the history.
        const check = levelOf(state) === "full" && state.check ? { ...state.check, approved: true } : undefined;

        if (check)
          await ops.record(state.branch, "You approved the stack's check with the design", checkSummary(check));

        await setState({ ...state, design: approved, members, ...(check && { check }) });

        return {};
      }

      if (resumeData?.reject) {
        await ops.record(
          state.branch,
          "You sent the design back",
          resumeData.reject,
        );
      }

      const issue = state.issue as Issue;
      const submitted = resumeData?.design?.trim();

      if (submitted) {
        // At `full` the tester writes the stack's check of the whole's criteria alongside, once.
        const testing =
          levelOf(state) === "full" && !state.check
            ? writeCheck(state, "The tester wrote the stack's check")
            : undefined;

        testing?.catch(() => {}); // awaited below; a review failure first must not leave it unhandled

        // Standard: the design and PR list are reviewed before you approve; a changed list is only proposed.
        let reviews: Reviews | undefined;

        if (state.lane === "standard") {
          reviews = await ops.withReviewCheckout(nameOf(state), (call) =>
            runReviewers(
              DESIGN_REVIEWERS,
              (skill) =>
                designReviewPrompt(issue, submitted, state.members, skill),
              call,
            ),
          );
          await ops.record(
            state.branch,
            `Design review: ${reviews.findings.length} finding${reviews.findings.length === 1 ? "" : "s"}`,
            describeReviews(reviews),
          );
        }

        if (testing) {
          state = { ...state, check: await testing };
          await setState(state);
        }

        return suspend({
          kind: "design-approval",
          message:
            "Human: read the design, then approve (or send it back with why).",
          design: submitted,
          ...(reviews && {
            findings: reviews.findings,
            proposed: reviews.proposed.map(memberOf),
            unreviewed: reviews.unparsed,
          }),
        });
      }

      return suspend({
        kind: "design",
        draft: issue.comments.join("\n\n---\n\n"),
        message: `Driver: write one technical design for the whole stack: the data model, shared shapes, and what each PR reuses.${resumeData?.reject ? `\nSent back: ${resumeData.reject}` : ""}`,
      });
    },
    schemas,
  );

  /**
   * Creates the sub-issue of every member that has none yet, saved one by one so a retry never creates one twice.
   * `place`: put each right after the member before it (an inserted split), instead of last.
   */
  const createMissing = async (
    state: StackState,
    setState: (s: StackState) => Promise<void>,
    place: boolean,
  ): Promise<StackState> => {
    const list: StackMember[] = [...state.members];

    for (const [index, member] of list.entries()) {
      if (member.number) continue;

      const { title, body } = memberIssue({
        parent: state.issue as Issue,
        branch: state.branch,
        design: state.design,
        index,
        total: list.length,
        member,
        lane: state.lane,
      });

      const number = await ops.createSubIssue(
        (state.issue as Issue).number,
        title,
        body,
        place && index > 0 ? list[index - 1].number : undefined,
      );

      list[index] = { ...member, number };

      await ops.record(state.branch, `Sub-item ${number} created`, title);

      state = { ...state, members: list };
      await setState(state);
    }

    return state;
  };

  /**
   * A finished member that was split at its plan approval: its other parts go in right after it, as sub-issues in
   * that place, and the parent's PR list and the later sub-issues' "n/total" titles follow.
   */
  const insertSplit = async (
    state: StackState,
    setState: (s: StackState) => Promise<void>,
    index: number,
  ): Promise<StackState> => {
    const member = state.members[index];
    const done = state.splitDone ?? [];

    if (member.byHand || done.includes(member.number!)) return state;

    const parts = await ops.splitOf(state.branch, member.number!);

    if (!parts.length) return state;

    // An older split recorded titles only.
    const inserted = parts.map((p) => (typeof p === "string" ? memberOf(p) : p));
    state = {
      ...state,
      members: [
        ...state.members.slice(0, index + 1),
        ...inserted,
        ...state.members.slice(index + 1),
      ],
      splitDone: [...done, member.number!],
    };
    await setState(state);
    await ops.record(
      state.branch,
      `PR ${index + 1} was split: ${inserted.length} more PR${inserted.length > 1 ? "s" : ""} after it`,
      inserted.map((m) => `- ${m.title}`).join("\n"),
    );
    state = await createMissing(state, setState, true);
    const total = state.members.length;
    await ops.updateIssueSection(
      (state.issue as Issue).number,
      "PRs in order",
      membersText(state.members),
    );
    // ponytail: only titles follow; a later sub-issue's body still says its old "PR n of total".
    for (let i = index + inserted.length + 1; i < total; i++)
      await ops.retitleIssue(
        state.members[i].number!,
        `${i + 1}/${total} ${state.members[i].title}`.slice(0, 250),
      );
    return state;
  };

  const setup = laneStep(
    "setup",
    Step,
    Step,
    async ({ state, setState }) => {
      await ops.createStackBranch(state.branch);
      await createMissing(state, setState, false);
      return {};
    },
    schemas,
  );

  const run = laneStep(
    "members",
    Step,
    Step,
    async ({ state, setState, resumeData, suspendData, suspend }) => {
      // Moving past a member means it is finished: merged, closed, or done by hand.
      const finished = async (index: number) => {
        const member = state.members[index];

        await ops.record(
          state.branch,
          `PR ${index + 1} of ${state.members.length} finished`,
          `${member.number} ${member.title}`,
        );
      };

      // Add a fix PR: a member scoped to the final check's failure goes last, and runs like any other.
      if (resumeData?.fixPr && suspendData?.kind === "final-failed") {
        const member = fixMember(state, (suspendData.failed ?? []) as string[], resumeData.note?.trim());
        state = { ...state, members: [...state.members, member], final: undefined };
        await setState(state);
        await ops.updateIssueSection((state.issue as Issue).number, "PRs in order", membersText(state.members));
        await ops.record(state.branch, "You added a fix PR for the final check", membersText([member]));
        state = await createMissing(state, setState, false);
      }

      let current = state.current;

      // The list can grow as it goes: a finished member's split is inserted right after it.
      for (let index = current; index < state.members.length; index++) {
        const member = state.members[index];
        const number = member.number!;

        if (index !== current) {
          await finished(current);
          current = index;
          state = { ...state, current };
          await setState(state);
        }

        if (!(await ops.issueOpen(number))) {
          state = await insertSplit(state, setState, index);
          continue;
        }

        if (member.byHand) {
          if (
            resumeData?.approve &&
            suspendData?.kind === "by-hand" &&
            suspendData.number === number
          ) {
            await ops.closeIssue(number, "Done by hand.");
            continue;
          }

          return suspend({
            kind: "by-hand",
            number,
            index,
            message: `PR ${index + 1} of ${state.members.length} is done by hand: ${member.title} (#${number}). Click Done when it is.`,
          });
        }

        if (!(await members.has(number))) {
          await members.start(number, state.branch);
          await ops.record(
            state.branch,
            `PR ${index + 1} of ${state.members.length} started`,
            `#${number} ${member.title}`,
          );
        }

        return suspend({
          kind: "member-running",
          number,
          index,
          message: `PR ${index + 1} of ${state.members.length} runs as its own card (#${number}). When its PR is merged into ${state.branch}, clean that card up and the next one starts.`,
        });
      }

      const total = state.members.length;

      if (current < total) await finished(current);

      state = { ...state, current: total };
      await setState(state);

      // The final check of the whole, once per finished stack (a fix PR clears it).
      const level = levelOf(state);

      if (state.final?.pass) return {};

      if (level === "off") {
        await ops.record(state.branch, "No final check", ACCEPTANCE_NOTES.off);
        return {};
      }

      const name = nameOf(state);
      const { baseline, checks: merged } = await ops.mergedChecks(state.branch);
      delete merged[name];
      const own = level === "full" && !!state.check?.approved;

      const { run: uatRun, report } = await ops.finalUat(
        state.branch,
        baseline,
        own ? state.check!.hash : undefined,
        merged,
      );

      const regression = Object.keys(merged);

      if (report.pass) requireReported(report, [...(own ? [name] : []), ...regression]);

      state = {
        ...state,
        final: {
          commit: report.commit,
          pass: report.pass,
          detail: report.detail,
          ...(report.checks && { checks: report.checks }),
          regression,
          own,
          run: uatRun,
        },
      };
      await setState(state);
      await ops.record(state.branch, `Final check ${report.pass ? "passed" : "failed"} (run ${uatRun})`, finalNote(state.final!));

      if (report.pass) return {};

      const failed = Object.entries(report.checks ?? {}).flatMap(([n, r]) => (r === "pass" ? [] : [n]));

      return suspend({
        kind: "final-failed",
        message: `The final check of the whole stack failed on ${state.branch}. Add a fix PR: a member scoped to this failure goes last and runs like the others. Or fix it another way and run the final check again.`,
        detail: report.detail,
        failed,
      });
    },
    schemas,
  );

  /** A member scoped to the final check's failure: the whole's criteria if the stack's own check failed, each failed merged check, else the build. */
  const fixMember = (state: StackState, failed: string[], note?: string): StackMember => {
    const name = nameOf(state);

    const acceptance = [
      ...(failed.includes(name) ? (parseWorkItem(state.issue as Issue).acceptance ?? []) : []),
      ...failed.filter((n) => n !== name).map((n) => `The merged check ${n} passes on ${state.branch}.`),
    ];

    return {
      title: "Fix the final check",
      byHand: false,
      why: [
        `The final check of the whole stack failed on ${state.branch} (${state.final?.commit}):\n\n${state.final?.detail}`,
        note && `The developer says: ${note}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      outcome: "The final check of the whole stack passes.",
      acceptance: acceptance.length ? acceptance : [`The project builds and runs on ${state.branch}.`],
    };
  };

  const finish = laneStep(
    "stack-pr",
    Step,
    z.object({ prUrl: z.string() }),
    async ({ state, setState }) => {
      const issue = state.issue as Issue;

      // The stack's approved check joins the regression suite in a commit of its own, on the commit it passed.
      if (levelOf(state) === "full" && state.check?.approved && state.final?.pass && !state.checkCommit && !state.prUrl) {
        state = {
          ...state,
          checkCommit: await ops.commitCheck(state.branch, state.final.commit, state.check.hash, state.check.covers ?? []),
        };
        await setState(state);
        await ops.record(state.branch, "Added the stack's check to the regression suite", state.checkCommit);
      }

      const opened = !state.prUrl;

      const prUrl =
        state.prUrl ||
        (await ops.openStackPr(
          state.branch,
          issue.title,
          prBody(await ops.prTemplate(), {
            issue,
            stack: {
              members: await Promise.all(
                state.members.map(async (m) => ({
                  ...(m.number && !m.byHand ? await ops.memberPr(state.branch, m.number) : null),
                  number: m.number,
                  title: m.title,
                  byHand: m.byHand,
                })),
              ),
              acceptance: state.final ? finalNote(state.final) : "Not acceptance-tested: acceptance is off for this stack.",
            },
          }),
        ));

      if (opened) await ops.record(state.branch, "Stack PR opened", prUrl);

      await setState({ ...state, prUrl });

      return { prUrl };
    },
    schemas,
  );

  return createWorkflow({
    id: "stack",
    description:
      "Stack: Factory stack issue → approved design → sub-issues → fast-lane members on one branch → final check → draft PR to the base branch",
    inputSchema: z.object({ issue: ItemId }),
    outputSchema: z.object({ prUrl: z.string() }),
    stateSchema: StackState,
  })
    .then(intake)
    .then(design)
    .then(setup)
    .then(run)
    .then(finish)
    .commit();
}
