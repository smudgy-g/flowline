export type RoleName = "planner" | "review" | "coder" | "tester" | "setup";

export type Role = {
  tools: "read" | "write";
  check: boolean;
  writes: "nothing" | "worktree" | "tests" | "setup";
  model: "planner" | "review" | "coder" | "tester";
  skills: "named" | "coder";
};

export const ROLES: Record<RoleName, Role> = {
  planner: { tools: "read", check: false, writes: "nothing", model: "planner", skills: "named" },
  review:  { tools: "read", check: false, writes: "nothing", model: "review",  skills: "named" },
  coder:   { tools: "write", check: true,  writes: "worktree", model: "coder",   skills: "coder" },
  tester:  { tools: "write", check: false, writes: "tests",    model: "tester",  skills: "named" },
  setup:   { tools: "write", check: false, writes: "setup",    model: "planner", skills: "named" },
};
