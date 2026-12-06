const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );

const ago = (t) => {
  if (!t) return "";

  const m = Math.floor((Date.now() - t) / 60000);
  return m < 1
    ? "just now"
    : m < 60
      ? `${m} min`
      : m < 1440
        ? `${Math.floor(m / 60)} h ${m % 60} min`
        : `${Math.floor(m / 1440)} d`;
};

// The work item's Markdown, escaped first: headings, lists, fenced code, `code`, **bold** and http(s) links only.
const inlineMd = (s) =>
  esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    );

function md(text) {
  const out = [];

  let para = [],
    list = null,
    code = null;

  const flush = () => {
    if (para.length) out.push(`<p>${inlineMd(para.join(" "))}</p>`);

    if (list) out.push(`</${list}>`);

    para = [];
    list = null;
  };

  for (const line of String(text ?? "").split("\n")) {
    if (code) {
      if (/^\s*```/.test(line)) {
        out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
        code = null;
      } else code.push(line);

      continue;
    }

    const h = /^#{1,6}\s+(.*)$/.exec(line);
    const li = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line);

    if (/^\s*```/.test(line)) {
      flush();
      code = [];
    } else if (h) {
      flush();
      out.push(`<h3>${inlineMd(h[1])}</h3>`);
    } else if (li) {
      const tag = li[1] ? "ul" : "ol";

      if (list !== tag) {
        flush();
        out.push(`<${tag}>`);
        list = tag;
      }

      out.push(`<li>${inlineMd(li[2])}</li>`);
    } else if (!line.trim()) flush();
    else {
      if (list) flush();

      para.push(line.trim());
    }
  }

  if (code) out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);

  flush();
  return `<div class="md">${out.join("")}</div>`;
}

// The card view's tabs. While a card's detail is built, tab() collects each section under its tab and leaves the rest
// (the ask, the status, the error) for the Now box.
const TABS = {
  brief: "Brief",
  plan: "Plan",
  changes: "Changes",
  friction: "Friction",
  history: "History",
};

let tabbed = {},
  openTab = null;

const tab = (name, html) => {
  if (html) tabbed[name] = (tabbed[name] ?? "") + html;

  return "";
};

/** A step running longer than this is probably stuck (a full test suite takes about 15 min, UAT about 20). */
const OVERDUE_MIN = 45;

const overdue = (c) =>
  c.kind === "running" && c.since && Date.now() - c.since > OVERDUE_MIN * 60000;

const isTest = (f) => /(?:^|\/)[^/]+\.(?:spec|test)\.[cm]?[jt]sx?$/.test(f);

// Factories this board shows: its own, plus any others tunnelled to the laptop (`?peers=worker2:4112`, remembered;
// `?peers=` forgets them).
// Each card keeps where it came from (`at`), so its buttons go back to that factory.
const peers = (() => {
  const asked = new URLSearchParams(location.search).get("peers");

  try {
    if (asked !== null) localStorage.setItem("peers", asked);

    return asked ?? localStorage.getItem("peers") ?? "";
  } catch {
    return asked ?? "";
  }
})();

const factories = [
  { at: "" },
  ...peers
    .split(",")
    .map((p) => /^([a-z0-9-]+):(\d+)$/.exec(p.trim()))
    .filter(Boolean)
    .map(([, name, port]) => ({ at: `http://localhost:${port}`, name })),
];

let projectWorkers = [],
  cards = [],
  openId = null,
  allPaused = false,
  shown = "";

async function refresh() {
  try {
    const results = await Promise.all(
      factories.map((f) =>
        fetch(`${f.at}/api/data`)
          .then((r) => r.json())
          .then((data) => ({
            f,
            data:
              data.repo === "{{repo}}" && data.base === "{{base}}"
                ? data
                : null,
          }))
          .catch(() => ({ f, data: null })),
      ),
    );

    const up = results.filter((r) => r.data);
    projectWorkers = up.map(({ f }) => f);

    if (!up.length) throw new Error("no factory answered");

    const many = factories.length > 1;

    const runs = [],
      issues = new Map();

    for (const { f, data } of up)
      for (const c of data.cards) {
        Object.assign(c, {
          at: f.at,
          factory: data.factory,
          id: `${f.at}|${c.issue}`,
          many,
        });

        if (c.column !== "Items") runs.push(c);
        else {
          const seen = issues.get(c.issue) ?? { ...c, startAt: [] };
          seen.startAt.push({ at: f.at, factory: data.factory });
          issues.set(c.issue, seen);
        }
      }

    // An issue any factory has a card for isn't one to start.
    cards = [
      ...[...issues.values()].filter(
        (i) => !runs.some((c) => c.issue === i.issue),
      ),
      ...runs,
    ];
    const data = up[0].data;
    allPaused = up.every((r) => r.data.allPaused);
    const pauseBtn = document.getElementById("pause-all");
    pauseBtn.textContent = allPaused ? "Resume all" : "Pause all";
    pauseBtn.title = allPaused
      ? "Everything is paused: runs stop before their next step."
      : "Runs finish the step they're on, then wait.";
    // Strike through unavailable peers or peers targeting a different project.
    document.getElementById("factories").innerHTML = results
      .map((r) =>
        r.data
          ? `the ${esc(r.data.factory)}`
          : `<s title="not answering">the ${esc(r.f.name ?? "factory")}</s>`,
      )
      .join(" · ");

    const down = results
      .filter((r) => !r.data)
      .map((r) => r.f.name ?? "this factory");

    document.getElementById("notice").innerHTML = [
      ...up
        .filter((r) => r.data.issuesError)
        .map(
          (r) =>
            `Couldn't list work items (${esc(r.data.factory)}): ${esc(r.data.issuesError)}`,
        ),
      ...down.map(
        (n) =>
          `Can't reach the ${esc(n)} factory: check its tunnel and project configuration.`,
      ),
    ]
      .map((m) => `<div class="notice">${m}</div>`)
      .join("");
    render(data.columns);
    document.getElementById("updated").textContent =
      `Updated ${new Date().toLocaleTimeString()}`;

    if (openId) {
      const c = cards.find((c) => c.id === openId);

      if (c && key(c) !== shown) openCard(openId);
    }
  } catch (e) {
    document.getElementById("updated").textContent =
      `Can't reach the factory: ${e.message}`;
  }
}

const key = (c) => `${c.kind}|${c.status}|${c.sandbox ?? ""}|${c.token ?? ""}`;

const FILTERS = { all: "All", stacks: "Stacks", items: "Work items" };

let filter = "all",
  boardColumns = [];

const inStack = (c) =>
  c.column === "Stacks" ||
  Boolean(c.stack) ||
  Boolean(c.lane?.base?.startsWith("stack/"));

const shows = (c, f = filter) => f === "all" || (f === "stacks") === inStack(c);

function setFilter(f) {
  filter = f;
  render();
}

function render(columns = boardColumns) {
  boardColumns = columns;
  const count = (k) => cards.filter((c) => c.kind === k).length;

  const label = {
    needs: "need you",
    running: "running",
    stuck: "stuck",
    paused: "paused",
    done: "ready to merge",
  };

  document.getElementById("counts").innerHTML = Object.keys(label)
    .filter(count)
    .map((k) => `<span class="pill ${k}">${count(k)} ${label[k]}</span>`)
    .join(" ");
  document.getElementById("filters").innerHTML = Object.entries(FILTERS)
    .map(
      ([f, name]) =>
        `<button class="pill filter${f === filter ? " on" : ""}" aria-pressed="${f === filter}" onclick="setFilter('${f}')">${name}<span class="count">${cards.filter((c) => shows(c, f)).length}</span></button>`,
    )
    .join("");
  // Five stages on screen; the server's columns stay as they are and each card shows its own.
  document.getElementById("board").innerHTML = BOARD_STAGES.map((st) => {
    const subs = columns.filter((col) => st.columns.includes(col));

    const inStage = subs.flatMap((col) =>
      cards.filter((c) => c.column === col && shows(c)),
    );

    return `<section class="stage ${st.cls}"><div class="stage-head"><span class="stage-pill"><span class="dot"></span>${st.name}<span class="count${inStage.some((c) => c.kind === "needs") ? " needs" : ""}">${inStage.length}</span></span><span class="stage-line"></span></div>
<div class="stage-subs">${subs.join(" · ")}</div>${
      inStage.map(cardHtml).join("") ||
      '<div class="empty">Nothing here right now</div>'
    }</section>`;
  }).join("");
}

const BOARD_STAGES = [
  { name: "Intake", cls: "intake", columns: ["Items", "Stacks"] },
  { name: "Plan", cls: "plan", columns: ["Plan"] },
  { name: "Build", cls: "build", columns: ["Code", "Tests"] },
  { name: "Review", cls: "review", columns: ["Review", "Your OK"] },
  { name: "Ship", cls: "ship", columns: ["UAT", "Draft PR"] },
];

const ICON = (d, cls = "") =>
  `<svg class="icon-svg ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="${d}"/></svg>`;

const STACK_ICON = ICON("M12 3l9 5-9 5-9-5z M3 13l9 5 9-5", "stack-icon");

const STATUS_ICON = {
  running: ICON("M21 12a9 9 0 1 1-9-9", "spin"),
  paused: ICON("M8 5v14M16 5v14"),
};

const laneChip = (c) =>
  c.column === "Items"
    ? c.stack
      ? '<span class="chip stack">Stack</span>'
      : ""
    : `<span class="chip">${c.standard ? "Standard" : "Fast"}</span>`;

const TYPES = { feature: "Feature", bug: "Bug", chore: "Chore" };

const typeChip = (c) =>
  TYPES[c.type]
    ? `<span class="chip type ${c.type}">${TYPES[c.type]}</span>`
    : "";

// The title is the card's button; its ::after covers the card, so the tracker link above it still opens on its own.
const cardHtml = (c) => {
  const since =
    c.kind === "running" || c.kind === "needs" || c.kind === "stuck"
      ? ago(c.since)
      : "";

  return `
  <article class="card ${c.kind}">
    <div class="card-top">${c.column === "Stacks" ? STACK_ICON : ""}<span>${esc(c.issue)}</span>${since ? `<span>· ${esc(since)}</span>` : ""}${c.url ? `<span>·</span><a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">tracker</a>` : ""}${c.many && c.column !== "Items" ? `<span>· ${esc(c.factory)}</span>` : ""}<span class="col">${esc(c.column)}</span></div>
    <button class="title" onclick="openCard('${esc(c.id)}')">${esc(c.title)}</button>
    <div class="card-status">${typeChip(c) || (c.column === "Items" ? laneChip(c) : "")}<span class="status">${STATUS_ICON[c.kind] ?? ""}${c.kind === "needs" ? "Needs you: " : ""}${esc(c.status)}${c.sandbox ? ` · Sandbox: ${esc(c.sandbox)}` : ""}</span></div>
  </article>`;
};

const TICK = ICON("M5 12l5 5 9-11");

// The five board stages as bars: done before the card's, its own in the colour of its kind, grey after.
function stepsBar(c) {
  if (c.column === "Items" || c.column === "Stacks") return "";

  const at = BOARD_STAGES.findIndex((st) => st.columns.includes(c.column));

  return `<ol class="stepper">${BOARD_STAGES.map((st, n) => {
    const cls = n < at || c.kind === "done" ? "ok" : n > at ? "" : c.kind;
    return `<li class="${cls}"><span class="bar"></span><span class="name">${cls === "ok" ? TICK : (STATUS_ICON[cls] ?? "")}${st.name}</span><span class="sub">${n === at ? `${esc(c.column)} · ${esc(c.status)}` : st.columns.join(" · ")}</span></li>`;
  }).join("")}</ol>`;
}

// The standard lane's reviewer findings at a plan or design gate: what is still open after its automatic revisions.
function reviewBlock(w) {
  if (!w.findings) return "";

  const skipped = w.unreviewed?.length
    ? `<p class="muted">No readable findings from ${esc(w.unreviewed.join(", "))}; skipped.</p>`
    : "";

  return `<h3>Reviewers: ${w.findings.length ? `${w.findings.length} still open (approve anyway, or send it back)` : "nothing open"}</h3>${w.findings.length ? `<ul>${w.findings.map((f) => `<li><b>${esc(f.severity)}</b> ${esc(f.description)}${f.file && f.file !== "issue" ? ` <code>${esc(f.file)}:${f.line}</code>` : ""}</li>`).join("")}</ul>` : ""}${skipped}`;
}

/** A proposed catalog change: "retire `id`: why", or "add|update `id`: name (group) · code: summary". */
const changeLine = (p) =>
  p.retire
    ? `retire <code>${esc(p.id)}</code>: ${esc(p.retire.reason)}`
    : `${p.update ? "update" : "add"} <code>${esc(p.id)}</code>: <b>${esc(p.name)}</b> (${esc(p.groupName ? `new group ${p.groupName}` : p.group)}) · ${esc((p.code ?? []).join(", "))}: ${esc(p.summary)}${p.not ? ` Not for: ${esc(p.not)}` : ""}`;

/** A proposed glossary change: "retire `id`: why", or "add|update `id`: term: meaning". */
const termChangeLine = (t) =>
  t.retire
    ? `retire <code>${esc(t.id)}</code>: ${esc(t.retire.reason)}`
    : `${t.update ? "update" : "add"} <code>${esc(t.id)}</code>: <b>${esc(t.term)}</b>: ${esc(t.meaning)}${t.not ? ` Not: ${esc(t.not)}` : ""}`;

function planBlock(plan) {
  return tab(
    "plan",
    plan
      ? `<h3>What changes</h3><p>${esc(plan.summary)}</p><h3>How it's tested</h3><p>${esc(plan.tests)}</p>`
      : "",
  );
}

// The work item's written history (.agents/artefacts/factory/history.md in its worktree), newest first.
function historyBlock(c) {
  const text = c.lane?.history;

  if (!text) return "";

  const entries = text
    .split(/^(?=## )/m)
    .filter((entry) => entry.trim())
    .reverse();

  return tab(
    "history",
    `<p class="muted">${entries.length} entries, newest first</p><div class="history">${entries.map((entry) => esc(entry.trim())).join("\n\n")}</div>`,
  );
}

function stepsBlock(c) {
  const steps = c.lane?.steps,
    done = c.lane?.stepsDone ?? 0;

  return tab(
    "changes",
    steps?.length
      ? `<details><summary>Coder steps: ${Math.min(done, steps.length)} of ${steps.length} given</summary><div style="padding:0 12px 12px">${steps.map((t, i) => `<p>${i < done ? "✓" : "·"} ${esc(t)}</p>`).join("")}</div></details>`
      : "",
  );
}

function coderBlock(c) {
  return tab(
    "changes",
    c.lane?.coderReply
      ? `<details><summary>What the coder said last</summary><div style="padding:0 12px 12px"><p>${esc(c.lane.coderReply)}</p></div></details>`
      : "",
  );
}

// The work item, on the Brief tab.
const issueBlock = (body) => tab("brief", body ? md(body) : "");

function membersBlock(s) {
  if (!s?.members?.length) return "";

  return tab(
    "plan",
    `<h3>PRs in order · on <code>${esc(s.branch)}</code></h3><ol class="members">${s.members.map((m, i) => `<li class="${i < s.current ? "done" : i === s.current ? "now" : ""}">${esc(m.title)}${m.byHand ? ' <span class="tag test">by hand</span>' : ""}${m.number ? ` <a href="https://github.com/{{repo}}/issues/${m.number}" target="_blank">#${m.number}</a>` : ""}${i < s.current ? " ✓" : ""}</li>`).join("")}</ol>`,
  );
}

// The stack's final check (acceptance level, own check, every merged check), or why there is none.
const finalBlock = (s) => {
  const f = s?.final;

  if (!f)
    return s?.acceptance?.level === "off"
      ? `<div class="why">No final check: acceptance is off for this stack.</div>`
      : "";

  return `<h3>Final check of the whole</h3><div class="why ${f.pass ? "green" : "red"}">${f.pass ? "Passed" : "Failed"} on <code>${esc(f.commit.slice(0, 12))}</code>${f.own ? ", with the stack's own check" : ""}. ${f.regression.length ? `Every merged check ran: ${f.regression.map((n) => `<code>${esc(n)}</code>`).join(", ")}.` : "No merged checks yet."}</div>`;
};

function stackDetail(c) {
  const w = c.waiting ?? {},
    s = c.stack;

  const designBlock = () =>
    tab(
      "plan",
      s?.design
        ? `<details><summary>The approved design</summary><pre class="design">${esc(s.design)}</pre></details>`
        : "",
    );

  const issue = () => issueBlock(s?.issueBody);

  if (w.kind === "design")
    return [
      `<div class="ask"><b>Agree the stack's technical design.</b> One design for every PR: the data model, shared shapes, and what each PR reuses. Every PR's plan must follow it, and it goes into each sub-issue. Write it with the driver, or here.</div>
     ${w.message?.includes("\n") ? `<div class="why">${esc(w.message.split("\n").slice(1).join("\n"))}</div>` : ""}
     ${tab("plan", `<textarea id="design" style="min-height:320px;font:13px/1.5 var(--mono)">${esc(w.draft ?? "")}</textarea>`)}${membersBlock(s)}${issue()}`,
      `<button class="btn primary" onclick="act('design')">Save design</button><span class="muted">You'll approve it next. Approving creates the sub-issues.</span>`,
    ];

  if (w.kind === "design-approval") {
    const proposed = w.proposed ?? [];
    return [
      `<div class="ask">Every PR in this stack follows this design. <b>Approve it</b>, or say what to change. Approving creates the stack branch and one sub-issue per PR.</div>
     ${tab("plan", `<pre class="design">${esc(w.design)}</pre>${s?.acceptance ? `<div class="why">${esc(s.acceptance.note)} After the last PR, a final check runs it on the finished stack branch${s.acceptance.level === "off" ? "; at off there is none" : s.acceptance.level === "full" ? ", with the stack's own check below and every merged check" : ", with every merged check"}.</div>` : ""}${itemCheckBlock(c, s?.check)}${reviewBlock(w)}`)}${membersBlock(s)}${tab("plan", proposed.length ? `<h3>The reviewers' proposed PR list</h3><ol class="members">${proposed.map((m) => `<li>${esc(m.title)}${m.byHand ? ' <span class="tag test">by hand</span>' : ""}</li>`).join("")}</ol>` : "")}${issue()}`,
      (s?.check
        ? `<label class="field">A note goes to<select id="send-to"><option value="driver">the design</option><option value="tester">the tester (the check)</option></select></label>`
        : "") +
        (proposed.length
          ? `<button class="btn approve-only" onclick="act('approve-proposed')">Approve with the proposed list</button>`
          : "") +
        decision(
          proposed.length
            ? "Approve with the current list"
            : s?.check
              ? "Approve design and check"
              : "Approve design",
          "To send it back instead, say what to change",
        ),
    ];
  }

  if (w.kind === "by-hand")
    return [
      `<div class="ask"><b>Do this step by hand</b>, then click Done. The factory doesn't do it (migrations, for example).</div><div class="why">${esc(w.message)}</div>${membersBlock(s)}${designBlock()}`,
      `<button class="btn primary" onclick="act('approve')">Done</button>`,
    ];

  if (w.kind === "final-failed")
    return [
      `<div class="ask">${esc(w.message)}</div><h3>What failed</h3><pre class="diff">${esc(w.detail ?? "")}</pre>${w.failed?.length ? `<p>Failing checks: ${w.failed.map((n) => `<code>${esc(n)}</code>`).join(", ")}</p>` : ""}${finalBlock(s)}${tab("plan", itemCheckBlock(c, s?.check))}${membersBlock(s)}${designBlock()}`,
      `<textarea id="why" rows="3" placeholder="Optional: a note for the fix PR"></textarea><button class="btn primary" onclick="act('fix-pr')">Add a fix PR</button><button class="btn" onclick="act('retry')">Run the final check again</button>`,
    ];

  if (w.kind === "member-running")
    return [
      `<div class="why blue">${esc(w.message)}</div>${membersBlock(s)}${designBlock()}`,
      `<button class="btn" onclick="act('retry')">Check again</button><span class="muted">Clean up does this for you.</span>`,
    ];

  if (c.kind === "done")
    return [
      c.merged
        ? `<div class="why green"><b>Accepted into {{base}}.</b> Clean up closes the work item and removes the card. The delivered change and its members stay in your tracker. The merge is on origin: <code>git pull</code> to get it in your own checkout.</div>${membersBlock(s)}`
        : `<div class="why green">Every member is merged into <code>${esc(s?.branch)}</code>, and the change into {{base}} is delivered. Review and merge it yourself.</div>${finalBlock(s)}${membersBlock(s)}`,
      c.merged
        ? `<button class="btn primary" onclick="cleanUp(false)">Clean up</button>`
        : "",
      c.prUrl
        ? `<a class="btn${c.merged ? "" : " primary"}" href="${esc(c.prUrl)}" target="_blank">Open the change</a>`
        : "",
    ];

  if (c.kind === "running")
    return [
      `<div class="why blue">${esc(c.status)}</div>${membersBlock(s)}`,
      "",
    ];

  return null; // stuck: the generic stuck view below
}

function detail(c) {
  const w = c.waiting ?? {};

  if (c.column === "Items" && c.stack)
    return [
      `<div class="ask">A stack, not started. Starting reads its PR list; then you agree one technical design for the whole stack. Approving the design creates the sub-issues, and the PRs run one after another.</div>${tab("brief", '<div id="item-body" class="muted">Reading the work item…</div>')}`,
      startButtons(c, "Start stack"),
    ];

  if (c.column === "Stacks") {
    const d = stackDetail(c);

    if (d) return d;
  }

  if (c.column === "Items")
    return [
      `<div class="ask">Not started. Starting reads the work item and sets up a run; then you agree a plan.</div>${tab("brief", '<div id="item-body" class="muted">Reading the work item…</div>')}`,
      startButtons(c, "Start"),
    ];

  if (c.kind === "running")
    return [
      `${overdue(c) ? `<div class="why red"><b>This is taking much longer than usual.</b> Check the worker and the latest output below. Tests are stopped after 40 min.</div>` : ""}
     <div class="why blue">${esc(c.status)}${ago(c.since) && ago(c.since) !== "just now" ? ` for ${esc(ago(c.since))}` : ""}. Nothing for you to do yet; the card moves when it's done.${c.lane?.cycles ? `\nBuild round ${c.lane.cycles}.` : ""}</div>
     ${c.column === "UAT" ? acceptanceBlock(c) : ""}${tab("changes", c.column === "Tests" ? `<h3>Live output</h3><pre class="diff" id="log" style="max-height:340px;overflow-y:auto;border:1px solid var(--line);border-radius:6px"></pre>` : "")}
     ${historyBlock(c)}${stepsBlock(c)}${coderBlock(c)}${planBlock(c.lane?.plan)}${issueBlock(c.lane?.issueBody)}`,
      "",
    ];

  if (c.kind === "done")
    return [
      c.merged
        ? `<div class="why green"><b>Accepted.</b> Clean up removes the worktree, the sandbox and the local branch, and closes the work item with a link to the delivered change. The merge is on origin: <code>git pull</code> to get it in your own checkout.</div>${planBlock(c.lane?.plan)}`
        : `<div class="why green">${c.lane?.acceptance?.level === "off" ? "Delivered without acceptance testing (acceptance is off)." : "Acceptance passed and the change is delivered."} Review and merge it yourself; the factory never merges. Once your tracker reports it accepted, you can clean up here.</div>${planBlock(c.lane?.plan)}`,
      (c.merged
        ? `<button class="btn primary" onclick="cleanUp(false)">Clean up</button>`
        : "") +
        (!c.githubPrUrl && c.githubRepo && !c.merged
          ? `<button class="btn primary" onclick="openGithubPr()">Create draft PR…</button>`
          : ""),
      (c.prUrl
        ? `<a class="btn${c.merged || c.githubRepo ? "" : " primary"}" href="${esc(c.prUrl)}" target="_blank">${c.githubRepo ? "Open delivery note" : "Open the change"}</a>`
        : "") +
        (c.githubPrUrl
          ? `<a class="btn primary" href="${esc(c.githubPrUrl)}" target="_blank" rel="noopener noreferrer">Open GitHub PR</a>`
          : ""),
    ];

  if (w.kind === "plan")
    return [
      `<div class="ask"><b>Agree a plan.</b> The planner couldn't write one. Write it here (what changes, and how it's tested), or ask the driver.</div>
     ${w.message?.includes("\n") ? `<div class="why">${esc(w.message.split("\n").slice(1).join("\n"))}</div>` : ""}
     ${tab(
       "plan",
       `<h3>What changes</h3><textarea id="summary">${esc(c.lane?.plan?.summary)}</textarea>
     <h3>How it's tested</h3><textarea id="tests">${esc(c.lane?.plan?.tests)}</textarea>`,
     )}${issueBlock(c.lane?.issueBody)}`,
      `<button class="btn primary" onclick="act('plan')">Save plan</button><span class="muted">You'll approve it next.</span>`,
    ];

  if (w.kind === "plan-approval") {
    const slices = w.slices ?? [];

    const proposed = w.proposedPrs?.length
      ? w.proposedPrs
      : slices.map((s) => s.title);

    const member = /^stack\//.test(c.lane?.base ?? "");
    return [
      `<div class="ask">${w.given ? "This is your plan, as written: the planner checked it and changed nothing. <b>Approve it</b>, or correct the item (or answer below) and send it back; the planner checks it again." : "This is what the coder will be told to do. <b>Approve it</b>, or send it back with what to change; the planner revises it."}</div>${w.itemProblems?.length ? `<div class="why red"><b>The corrected item can't be used yet.</b> This plan is still from the run's earlier copy. Fix the item, then send the plan back again.${w.itemProblems.map((p) => `<p>• ${esc(p)}</p>`).join("")}</div>` : ""}${w.scope ? `<div class="why">This PR is one part of a split: <b>${esc(w.scope)}</b></div>` : ""}${checkBlock(w)}${sizeBlock(w, member)}${tab("plan", `${acceptanceBlock(c)}${itemCheckBlock(c)}${w.questions?.length ? `<h3>Open questions (the plan uses the defaults given)</h3>${w.questions.map((q) => `<p>• ${esc(q)}</p>`).join("")}` : ""}${reviewBlock(w)}`)}${planBlock(w.plan)}${tab(
        "plan",
        `${w.reliedOn?.length ? `<p class="muted">Relies on ADRs ${esc(w.reliedOn.join(", "))}.</p>` : ""}${w.usesPrimitives?.length ? `<p class="muted">Uses primitives: ${esc(w.usesPrimitives.join(", "))}.</p>` : ""}${w.carried ? `<div class="why"><b>Drafted with an earlier plan.</b> The ADRs, catalog and glossary changes below came with the plan this one replaced: check they still match it before you approve.</div>` : ""}${w.adrs?.length ? `<h3>Decisions to record: approving the plan approves ${w.adrs.length > 1 ? "these ADRs" : "this ADR"}, committed when the change is delivered</h3>${w.adrs.map((a) => `<div class="why" style="white-space:pre-wrap">${esc(a)}</div>`).join("")}` : ""}${w.newPrimitives?.length ? `<h3>Catalog changes: proposed with the plan, confirmed when you approve the outcome (an added entry's code must be in the change), then committed with the ADRs; a retired entry moves to retired/primitives.yaml</h3>${w.newPrimitives.map((p) => `<div class="why">${changeLine(p)}</div>`).join("")}` : ""}${w.newTerms?.length ? `<h3>Glossary changes: approving the plan approves them, committed with the ADRs; a retired term moves to retired/context.yaml</h3>${w.newTerms.map((t) => `<div class="why">${termChangeLine(t)}</div>`).join("")}` : ""}
     <details${proposed.length ? " open" : ""}><summary>${w.proposedPrs?.length ? "The reviewers propose splitting this into PRs" : slices.length ? "Split into the planner's PRs" : "Split this into PRs"}</summary><div style="padding:0 12px 12px"><p class="muted">One PR per line, in order. ${member ? "This card keeps the first and replans for it; the rest become sub-issues right after it when it finishes." : "The item becomes a stack of these PRs: each its own card and PR into the stack's branch, shipped to the base branch as one when all are merged. This plan is the stack's design, and each PR gets its own plan for you to approve."} A planner's PR keeps its share of the criteria; one of your own gets all of the item's.</p><textarea id="parts" rows="4">${esc(proposed.map((p, i) => `${i + 1}. ${p}`).join("\n"))}</textarea><button class="btn" onclick="act('split')">Split into PRs</button></div></details>`,
      )}${issueBlock(c.lane?.issueBody)}`,
      (c.lane?.check
        ? `<label class="field">A note goes to<select id="send-to"><option value="planner">the planner (the plan)</option><option value="tester">the tester (the check)</option><option value="both">both</option></select></label>`
        : "") +
        decision(
          slices.length && w.splitMode === "auto"
            ? "Approve plan and split"
            : c.lane?.check
              ? "Approve plan and check"
              : "Approve plan",
          "To send it back instead, say what to change",
          c,
        ),
    ];
  }

  if (w.kind === "check-approval")
    return [
      `<div class="ask">${esc(w.message)}</div>${tab("changes", itemCheckBlock(c))}${historyBlock(c)}${planBlock(c.lane?.plan)}`,
      decision(
        "Approve check",
        "To send it back to the tester instead, say what to change",
        c,
      ),
    ];

  if (w.kind === "check-failed")
    return [
      `<div class="ask">${esc(w.message)}</div><h3>What failed</h3><pre class="diff">${esc(w.detail ?? "")}</pre>${tab("changes", regressionBlock(c) + itemCheckBlock(c))}${historyBlock(c)}${coderBlock(c)}${planBlock(c.lane?.plan)}`,
      `<textarea id="why" rows="3" placeholder="Optional: a note for the coder, or for the tester"></textarea><button class="btn primary" onclick="act('fix-code')">Fix the code</button>${w.own ? `<button class="btn" onclick="act('fix-check')">Fix the check</button>` : ""}`,
    ];

  if (w.kind === "outcome-approval") {
    const files = w.files ?? [],
      sensitive = w.sensitive ?? [],
      notes = w.lowNotes ?? [],
      catalog = w.catalog ?? [];

    return [
      `<div class="ask">The change is built, tested and reviewed. <b>Read the diff and approve it</b>, or send it back with what's wrong. Approving pushes the branch and ${c.lane?.acceptance?.level === "off" ? "delivers it without acceptance testing (acceptance is off)" : "runs UAT"}.</div>
 <div class="checks"><span>Lint</span><span>Type check</span><span>Changed tests</span><span>Full test suite</span><span>Review: ${notes.length ? `${notes.length} note${notes.length > 1 ? "s" : ""}` : "no findings"}</span></div>
 ${sensitive.length ? `<div class="why"><b>${sensitive.length} sensitive file${sensitive.length > 1 ? "s" : ""}</b> matched the project's sensitive-path rules. Read ${sensitive.length > 1 ? "these" : "this one"} closely.</div>` : ""}
 ${tab(
   "changes",
   `${catalog.length ? `<h3>Catalog changes proposed with the plan: approving keeps the ✓ ones for the catalog</h3>${catalog.map((c) => `<div class="why">${c.dropped ? "✗" : "✓"} ${changeLine(c.entry)}${c.dropped ? ` · dropped, ${esc(c.dropped)}` : ""}</div>`).join("")}` : ""}
 ${notes.length ? `<h3>Review notes (medium and low, not blocking: send it back if one matters)</h3><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
 <h3>Changed files · build round ${c.lane?.cycles ?? "?"}</h3>
 <ul class="files">${files.map((f) => `<li id="stat-${esc(f)}"><span>${esc(f)}</span>${sensitive.includes(f) ? '<span class="tag">sensitive</span>' : isTest(f) ? '<span class="tag test">test</span>' : ""}</li>`).join("")}</ul>
 <div class="open-diff"><a class="btn" href="${esc(c.at)}/diff/${esc(c.issue)}" target="_blank">Open the diff</a>${EDITOR && !c.at ? `<button class="btn" onclick="openEditor()">Open in editor</button>` : ""}</div>`,
 )}${planBlock(c.lane?.plan)}${historyBlock(c)}${stepsBlock(c)}${coderBlock(c)}`,
      decision(
        "Approve change",
        "To send it back instead, say what's wrong",
        c,
      ),
    ];
  }

  if (w.kind === "size-limit")
    return [
      `<div class="ask">${esc(w.message)}</div>${(w.files ?? []).length ? `<h3>Biggest files</h3>${w.files.map((f) => `<p>• ${esc(f.file)}: ${f.lines} lines</p>`).join("")}` : ""}${historyBlock(c)}${stepsBlock(c)}${coderBlock(c)}${planBlock(c.lane?.plan)}`,
      `<button class="btn primary" onclick="act('approve')">Carry on</button>`,
    ];

  if (w.kind === "paused")
    return [
      `<div class="ask">${esc(w.message)}</div>${historyBlock(c)}${stepsBlock(c)}${coderBlock(c)}${planBlock(c.lane?.plan)}`,
      "",
    ];

  // Everything else is stuck.
  const retry = [
    "error",
    "changed",
    "cycle-limit",
    "no-change",
    "findings",
  ].includes(w.kind);

  const setup =
    w.step === "uat" && /never reached a verdict/.test(w.message ?? "");

  return [
    `${setup ? `<div class="why red"><b>Setup problem, not your change.</b> UAT didn't get as far as testing anything, so nothing was sent back to the coder.</div>` : ""}
     <div class="why red">${esc(w.message ?? c.error ?? c.status)}</div>
     ${w.kind === "findings" && w.reply ? `<details open><summary>What the reviewer wrote</summary><div style="padding:0 12px 12px;white-space:pre-wrap">${esc(w.reply)}</div></details>` : ""}
     ${retry ? `<p class="muted">Fix the cause (or ask the driver to), then retry.</p>` : ""}
     ${!w.kind ? `<p class="muted">The run stopped unexpectedly. Ask the driver to look at it.</p>` : ""}${historyBlock(c)}${stepsBlock(c)}${coderBlock(c)}${planBlock(c.lane?.plan)}`,
    retry
      ? `<button class="btn primary" onclick="act('retry')">Retry</button>${w.kind === "error" && c.lane?.workItem ? `<button class="btn" onclick="recreateSandbox()">Recreate sandbox</button>` : ""}${w.kind === "no-change" ? `<button class="btn" onclick="act('proceed')">Proceed to the checks as it is</button>` : ""}${w.kind === "changed" ? `<textarea id="why" rows="3" placeholder="…or say why and send it back to the coder"></textarea><button class="btn" onclick="act('reject')">Send back</button>` : w.kind === "cycle-limit" || w.kind === "no-change" ? `<textarea id="why" rows="3" placeholder="Optional: a decision for the coder and reviewer (it overrides the plan)"></textarea>` : ""}`
      : "",
  ];
}

// The planner's check of the plan: blocking questions for the developer, or ready, and minor notes.
const checkBlock = (w) =>
  (w.blocking?.length
    ? `<div class="why red"><b>The planner's questions: answer them when you send the plan back, or correct the item first.</b>${w.blocking.map((q) => `<p>• ${esc(q)}</p>`).join("")}</div>`
    : w.blocking
      ? `<p class="muted">The planner's check: ready.</p>`
      : "") +
  (w.minor?.length
    ? `<h3>Minor notes (not blocking)</h3>${w.minor.map((q) => `<p>• ${esc(q)}</p>`).join("")}`
    : "");

// The planner's size estimate, and the slices it proposes over the limit (pullRequests.split auto or ask).
const sizeBlock = (w, member) =>
  (w.estimate
    ? `<p class="muted">The planner estimates about ${w.estimate} changed lines (limit ${w.limit}).</p>`
    : "") +
  (w.slices?.length
    ? `<div class="why"><b>Over the limit.</b> ${w.splitMode === "auto" ? `Approving splits it into ${member ? "these PRs: this card keeps the first" : "a stack of these PRs, each with its own plan for you to approve"}.` : "The planner proposes these PRs: Split below, or approve to build it whole."}${w.slices.map((s, i) => `<p>${i + 1}. <b>${esc(s.title)}</b>: ${s.acceptance.map(esc).join("; ")}</p>`).join("")}</div>`
    : "");

const TRIAL = {
  fails: ["", "Fails on the base branch, as it should before the change."],
  passes: [
    " red",
    "<b>Already passes on the base branch — it does not test this change.</b> Send it back to the tester, or edit it.",
  ],
  "cannot-run": [
    " red",
    "<b>Could not run on the base branch.</b> Send it back to the tester, or edit it, or fix the acceptance adapter.",
  ],
};

// The item's check (acceptance full): written by the tester from the item alone; the coder never sees it. Its files
// are editable here: saving tries the edit on the base branch again.
function itemCheckBlock(c, k = c.lane?.check) {
  if (!k) return "";

  const [tone, said] = TRIAL[k.trial];
  const files = Object.entries(k.files ?? {});
  return `<h3>The item's check${k.approved ? " (approved)" : ""}: the coder never sees it, only its assumptions</h3><div class="why${tone}">${said}${k.trial === "fails" ? "" : `<pre style="white-space:pre-wrap">${esc(k.detail)}</pre>`}</div>${k.assertions.length ? `<p>It asserts:</p><ul>${k.assertions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : ""}${k.assumptions.length ? `<p>It relies on (the coder gets these as requirements):</p><ul>${k.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : ""}${k.covers?.length ? `<p>Once merged, it also runs when these change: ${k.covers.map((g) => `<code>${esc(g)}</code>`).join(", ")}</p>` : ""}${files.length ? `<details><summary>The script (${files.length} file${files.length > 1 ? "s" : ""}): read or edit it</summary><div style="padding:0 12px 12px">${files.map(([f, t]) => `<label class="field"><code>${esc(f)}</code><textarea data-check-file="${esc(f)}" rows="${Math.min(24, t.split("\n").length + 1)}">${esc(t)}</textarea></label>`).join("")}${k.approved ? "" : `<button class="btn" onclick="act('edit-check')">Save my edit and try it again</button>`}</div></details>` : ""}`;
}

// The merged checks the last UAT ran beside the item's own, and why each was selected.
const regressionBlock = (c) => {
  const r = Object.entries(c.lane?.regression ?? {});
  return r.length
    ? `<h3>Regression checks run</h3><ul>${r.map(([name, why]) => `<li><code>${esc(name)}</code>: ${esc(why)}</li>`).join("")}</ul>`
    : "";
};

// The acceptance level the run uses: the item's Acceptance mode, else its lane's default.
const acceptanceBlock = (c) =>
  c.lane?.acceptance
    ? `<p class="muted">${esc(c.lane.acceptance.note)}</p>`
    : "";

// One button per factory that lists the work item; the first is the default.
const startButtons = (c, label) =>
  c.startAt
    .map(
      (s, i) =>
        `<button class="btn${i ? "" : " primary"}" onclick="startItem('${esc(s.at)}', '${esc(c.issue)}')">${label}${c.many ? ` on ${esc(s.factory)}` : ""}</button>`,
    )
    .join("");

// A run keeps the UAT journeys it started with; when the factory's changed since, approving can move it onto them.
// One button: empty note approves, a note sends it back. Approve buttons never silently drop typed text.
const decision = (yes, placeholder, c) =>
  `<textarea id="why" rows="3" placeholder="${placeholder}" oninput="whyChanged()"></textarea><button id="decide" class="btn primary" data-yes="${esc(yes)}" onclick="act(document.getElementById('why').value.trim() ? 'reject' : 'approve')">${yes}</button>${c?.newerUat ? `<button class="btn approve-only" onclick="act('approve-latest-uat')" title="Forward only: UAT then judges this against factory ${esc(c.newerUat.head.slice(0, 7))}">${yes} on the latest UAT journeys</button><span class="muted">UAT journeys changed since this started: ${c.newerUat.files.map(esc).join(", ")}</span>` : ""}`;

function whyChanged() {
  const note = document.getElementById("why").value.trim();
  const button = document.getElementById("decide");
  button.textContent = note ? "Send back with this note" : button.dataset.yes;
  document
    .querySelectorAll(".approve-only")
    .forEach((b) => (b.disabled = !!note));
}

function pauseButtons(c) {
  if (allPaused)
    return c.kind === "paused" || c.kind === "running"
      ? `<span class="muted">Everything is paused; Resume all is at the top.</span>`
      : "";

  if (c.kind === "paused")
    return `<button class="btn primary" onclick="pauseRun(false)">Resume</button>`;

  if (!["running", "needs", "stuck"].includes(c.kind)) return "";

  return c.pauseRequested
    ? `<span class="muted">Pausing before its next step.</span><button class="btn" onclick="pauseRun(false)">Don't pause</button>`
    : `<button class="btn" onclick="pauseRun(true)" title="It finishes the step it's on, then waits">Pause</button>`;
}

const opened = () => cards.find((c) => c.id === openId);

async function recreateSandbox() {
  const c = opened();

  if (
    confirm(
      "Replace this sandbox and rerun setup? The worktree stays; sandbox-local services and data are lost.",
    )
  ) {
    // Recreate keeps the error wait on purpose; say so, or the old error reads like a new failure.
    if (await post(`${c.at}/api/recreate/${c.issue}`, { token: c.token }))
      alert(
        "Sandbox recreated and setup passed. The card still shows the earlier error until you press Retry.",
      );
  }
}

async function pauseRun(on) {
  const c = opened();
  await post(`${c.at}/api/pause/${c.issue}`, { on });
}

// New item and New stack: a form, one field per section. The server writes the sections the lane reads
// (rules.ts itemBody) and checks them as intake does before it creates anything.

// A list field (Acceptance, a PR's Acceptance): one input per entry. Enter adds the next.
const listRow = (placeholder) =>
  `<div class="row"><input placeholder="${esc(placeholder)}" onkeydown="if (event.key === 'Enter') { event.preventDefault(); addRow(this.closest('.rows')); }"><button type="button" class="icon" title="Remove" onclick="this.parentElement.remove()">×</button></div>`;

const listField = (cls, label, hint, placeholder) =>
  `<div class="field">${label}<span class="hint">${hint}</span><div class="rows ${cls}" data-placeholder="${esc(placeholder)}">${listRow(placeholder)}</div><button type="button" class="btn small" onclick="addRow(this.previousElementSibling)">+ Add</button></div>`;

function addRow(rows) {
  rows.insertAdjacentHTML("beforeend", listRow(rows.dataset.placeholder));
  rows.lastElementChild.querySelector("input").focus();
}

const textField = (id, label, hint, rows = 3) =>
  `<label class="field">${label}<span class="hint">${hint}</span><textarea id="${id}" rows="${rows}"></textarea></label>`;

const memberBlock = () =>
  `<fieldset class="member"><legend></legend>
<div class="member-tools"><button type="button" class="icon" title="Move up" onclick="const m = this.closest('.member'); m.previousElementSibling?.before(m)">↑</button><button type="button" class="icon" title="Move down" onclick="const m = this.closest('.member'); m.nextElementSibling?.after(m)">↓</button><button type="button" class="icon" title="Remove" onclick="this.closest('.member').remove()">×</button></div>
<label class="field">Title<input class="m-title" placeholder="What this PR changes" autocomplete="off"></label>
<label class="check"><input type="checkbox" class="m-hand"> I'll do this one by hand (the factory skips it, a migration for example)</label>
${listField("m-acceptance", "Acceptance", "Required unless done by hand.", "An observable fact that shows this PR is done")}</fieldset>`;

function newItem(stack) {
  openId = null;
  document.getElementById("drawer-body").innerHTML = `
    <div class="top"><div><div class="eyebrow">new ${stack ? "stack" : "work item"}</div>
<h2>${stack ? "A feature as several changes" : "One outcome to deliver"}</h2></div>
<button class="close" onclick="closeCard()" aria-label="Close">${ICON("M6 6l12 12M18 6L6 18")}</button></div>
    <div class="content form" id="new-form" data-stack="${stack ? "1" : ""}">
<label class="field">Title<input id="new-title" placeholder="One line saying what changes" autocomplete="off"></label>
${textField("new-why", "Why", "The problem or need behind it.")}
${textField("new-outcome", "Outcome", "What is true when it is done.")}
${listField("new-acceptance", "Acceptance", stack ? "The observable facts that show the whole feature is done." : "The observable facts that show it is done.", "An observable fact that shows it is done")}
${textField("new-out", "Out of scope", "Optional. What this deliberately leaves alone.", 2)}
<label class="field">Type<select id="new-type"><option value="feature">Feature</option><option value="bug">Bug</option><option value="chore">Chore</option></select></label>
${stack ? `<div class="field">PRs in order<span class="hint">One change each, run one after another. A PR uses the stack's Why, Outcome and Out of scope.</span><div id="new-members">${memberBlock()}</div><button type="button" class="btn small" onclick="document.getElementById('new-members').insertAdjacentHTML('beforeend', memberBlock())">+ Add PR</button></div>` : textField("new-plan", "Implementation plan", "Optional. How you would build it; the planner starts from this.", 4)}
<label class="field">Lane<span class="hint">Standard adds plan review and a wider code review.</span><select id="new-lane"><option value="fast lane">Fast lane</option><option value="standard">Standard</option></select></label>
<label class="field">Acceptance mode<span class="hint">Empty uses the lane's default. Build runs the project's acceptance adapter; full adds the item's own check, written by a separate tester; off delivers without acceptance testing.</span><select id="new-acceptance-mode"><option value="">Lane default</option><option value="full">Full</option><option value="build">Build</option><option value="off">Off</option></select></label>
<div id="new-error" class="why red" style="display:none"></div>
    </div>`;
  document.getElementById("actions").innerHTML =
    `<button class="btn outline" onclick="closeCard()">Cancel</button><button class="btn primary" onclick="createItem()">Create</button>`;
  document.getElementById("overlay").className = "open";
  document.getElementById("new-title").focus();
}

const entries = (rows) =>
  [...rows.querySelectorAll("input")]
    .map((i) => i.value.trim())
    .filter(Boolean);

async function createItem() {
  const form = document.getElementById("new-form");
  const value = (id) => document.getElementById(id)?.value.trim() || undefined;
  const title = value("new-title");

  const fail = (message) => {
    const el = document.getElementById("new-error");
    el.textContent = message;
    el.style.display = "";
    el.scrollIntoView({ block: "nearest" });
  };

  if (!title) return fail("A title is needed.");

  const item = {
    why: value("new-why"),
    outcome: value("new-outcome"),
    acceptance: entries(form.querySelector(".new-acceptance")),
    outOfScope: value("new-out"),
    implementationPlan: value("new-plan"),
    lane: value("new-lane"),
    acceptanceMode: value("new-acceptance-mode"),
    items: form.dataset.stack
      ? [...form.querySelectorAll(".member")]
          .map((m) => ({
            title: m.querySelector(".m-title").value.trim(),
            byHand: m.querySelector(".m-hand").checked,
            acceptance: entries(m.querySelector(".m-acceptance")),
          }))
          .filter((m) => m.title || m.byHand || m.acceptance.length)
      : undefined,
  };

  if (item.items?.some((m) => !m.title)) return fail("Every PR needs a title.");

  const r = await fetch("/api/new", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title, item, type: value("new-type") }),
  });

  const data = await r
    .json()
    .catch(() => ({ error: "The tracker gave no reply" }));

  if (!r.ok)
    return fail(`Could not create it:\n${data.error.replace(/#+ /g, "")}`);

  closeCard();
  refresh();
}

async function pauseAll() {
  const btn = document.getElementById("pause-all");
  btn.disabled = true;
  await Promise.all(
    projectWorkers.map((f) =>
      fetch(`${f.at}/api/pause/all`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ on: !allPaused }),
      }).catch(() => {}),
    ),
  );
  btn.disabled = false;
  refresh();
}

const abandonButton = `<button class="btn quiet-red" onclick="cleanUp(true)">Abandon…</button>`;

async function cleanUp(abandon) {
  if (
    abandon &&
    !confirm(
      "Abandon this task? Its worktree, local branch and any uncommitted changes are deleted, and the card goes. A pushed branch and anything already delivered stay in your tracker.",
    )
  )
    return;

  const c = opened();
  const done = await post(`${c.at}/api/cleanup/${c.issue}`, { abandon });

  if (done?.behind)
    alert(
      `Cleaned up. Your local ${done.base} is ${done.behind} commit${done.behind > 1 ? "s" : ""} behind origin/${done.base}: run git pull to get the merged change.`,
    );
}

function openCard(id) {
  const c = cards.find((c) => c.id === id);

  if (!c) return;

  const typing =
    document.activeElement?.matches?.("#overlay input, #overlay textarea") &&
    openId === id;

  if (typing) return; // don't wipe what you're writing; it refreshes when you're done

  if (openId !== id) openTab = null;

  openId = id;
  frictionOpen = false;
  shown = key(c);
  tabbed = {};
  const [body, actions, links = ""] = detail(c);
  frictionBlock(c);
  const tabs = Object.keys(TABS).filter((t) => tabbed[t]);

  // Plan while the plan or design is agreed, Changes from Code onwards, else Brief; a tab you picked stays picked.
  const start =
    ["plan", "plan-approval", "design", "design-approval"].includes(
      c.waiting?.kind,
    ) || ["Plan", "Stacks"].includes(c.column)
      ? "plan"
      : c.column === "Items"
        ? "brief"
        : "changes";

  openTab = [openTab, start].find((t) => tabs.includes(t)) ?? tabs[0];

  const since = ["running", "needs", "stuck"].includes(c.kind)
    ? ago(c.since)
    : "";

  const reported = c.friction?.reported.length;
  document.getElementById("drawer-body").innerHTML = `
    <div class="top"><div class="head"><div class="meta">${c.column === "Stacks" ? STACK_ICON : ""}<span>${esc(c.issue)}</span>${since ? `<span>· ${esc(since)}</span>` : ""}${c.url ? `<span>·</span><a href="${esc(c.url)}" target="_blank">work item</a>` : ""}${c.many && c.column !== "Items" ? `<span>· on ${esc(c.factory)}</span>` : ""}</div><h2>${esc(c.title)}</h2><div class="chips">${typeChip(c)}${laneChip(c)}${c.lane?.workItem ? `<span class="chip mono">${esc(c.lane.workItem)}</span>` : ""}</div></div>
<button class="close" onclick="closeCard()" aria-label="Close">${ICON("M6 6l12 12M18 6L6 18")}</button></div>
    ${stepsBar(c)}<section class="now-box ${c.kind}">${c.kind === "idle" ? "" : `<div class="now-title">${c.kind === "done" ? TICK : (STATUS_ICON[c.kind] ?? "")}${esc(c.status)}</div>`}<div id="item-changed"></div>${body}<div class="now-actions" id="now-actions">${actions}</div></section>${
      tabs.length
        ? `<div class="tabs" role="tablist">${tabs.map((t) => `<button role="tab" data-tab="${t}" aria-selected="${t === openTab}" onclick="showTab('${t}')">${TABS[t]}${t === "friction" && reported ? `<span class="count">${reported}</span>` : ""}</button>`).join("")}</div>${tabs.map((t) => `<div class="content" data-panel="${t}"${t === openTab ? "" : " hidden"}>${tabbed[t]}</div>`).join("")}`
        : ""
    }`;
  document.getElementById("actions").innerHTML =
    (c.kind === "needs" ||
    c.kind === "stuck" ||
    (c.kind === "done" && !c.merged && c.column !== "Stacks")
      ? abandonButton
      : "") +
    pauseButtons(c) +
    links +
    `<button class="btn outline" onclick="closeCard()">Close</button>`;
  document.getElementById("overlay").className = "open";

  if (c.waiting?.kind === "outcome-approval") loadDiff(c);

  loadLog();
  loadItem(c);
  loadChanged(c);
}

// A started card says when its work item was corrected since the run read it: read when the card opens, not polled.
async function loadChanged(c) {
  if (!c.lane) return;

  const r = await fetch(`${c.at}/api/changed/${c.issue}`).catch(() => null);
  const changed = r?.ok ? (await r.json()).changed : [];
  const el = document.getElementById("item-changed");

  if (!el || !changed?.length || opened()?.id !== c.id) return;

  const what = `<b>The item changed since this run read it</b> (${esc(changed.join(", "))}).`;

  el.innerHTML = c.lane.plan
    ? `<div class="why red">${what} The plan is approved, so the run keeps its copy: its acceptance is what the tester judges. To build the corrected item, abandon and restart.${c.kind === "running" || c.merged ? "" : `<p><button class="btn" onclick="abandonAndRestart()">Abandon and restart…</button></p>`}</div>`
    : `<div class="why">${what} Send the plan back and the planner revises against the corrected item.</div>`;
}

async function abandonAndRestart() {
  if (
    !confirm(
      "Abandon this run and start the item again? Its worktree, local branch and any uncommitted changes are deleted; the new run reads the corrected item and you agree a new plan.",
    )
  )
    return;

  const c = opened();

  if (await post(`${c.at}/api/cleanup/${c.issue}`, { abandon: true }))
    await startItem(c.at, c.issue);
}

// A card not yet started shows the work item itself, read through the tracker when opened.
async function loadItem(c) {
  const el = document.getElementById("item-body");

  if (!el) return;

  const r = await fetch(`${c.at}/api/item/${c.issue}`);

  if (r.ok) {
    el.className = "";
    el.innerHTML = md(await r.text());
  } else
    el.textContent = `Could not read the work item: ${(await r.json()).error}`;
}

async function loadLog() {
  const el = document.getElementById("log");
  const c = opened();

  if (!el || !c) return;

  const text = await (await fetch(`${c.at}/api/log/${c.issue}`)).text();
  const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
  el.innerHTML =
    text
      .split("\n")
      .map(
        (l) =>
          `<div class="${/^===/.test(l) ? "h" : /✗|×|FAIL|failed/i.test(l) ? "d" : ""}">${esc(l)}</div>`,
      )
      .join("") || '<div class="muted">No output yet.</div>';

  if (atEnd) el.scrollTop = el.scrollHeight;
}

// Friction (WORKFLOW.md): what slowed the agents down. Nothing changes on its own; every
// button here is one click on one entry.
let frictionOpen = false;

const FRICTION_SCOPES = { project: "the project's", factory: "Flowline's" };

/** One item's reports with the same role and kind (a reviewer repeating itself each round) shown once: [entry, index, count]. */
const collapsed = (reported) => {
  const first = new Map();
  reported.forEach((e, i) => {
    const key = `${e.role} ${e.kind}`;
    const seen = first.get(key);

    if (seen) seen[2]++;
    else first.set(key, [e, i, 1]);
  });
  return [...first.values()];
};

function frictionEntry(at, item, e, i, showItem) {
  const scope = `<select onchange="frictionPost('${esc(at)}', '${esc(item)}', ${i}, 'scope', { scope: this.value })">${Object.entries(
    FRICTION_SCOPES,
  )
    .map(
      ([v, label]) =>
        `<option value="${v}"${e.scope === v ? " selected" : ""}>${label}</option>`,
    )
    .join("")}</select>`;

  const fix = e.workItem
    ? `<span class="muted">work item ${esc(e.workItem)}</span>`
    : `<button class="btn" onclick="frictionPost('${esc(at)}', '${esc(item)}', ${i}, 'item')">New item</button>`;

  const send =
    e.scope !== "factory"
      ? ""
      : e.issue
        ? `<a href="${esc(e.issue)}" target="_blank" rel="noopener noreferrer">sent to Flowline</a>`
        : `<button class="btn" onclick="issuePreview('${esc(at)}', '${esc(item)}', ${i})">Send to Flowline…</button>`;

  return `<li><b>${esc(e.kind)}</b> · ${esc(e.role)}${showItem ? ` on ${esc(item)}` : ""}: ${esc(e.text)}<div class="friction-actions">${scope}${fix}${send}</div></li>`;
}

function frictionBlock(c) {
  const f = c.friction;

  if (!f) return "";

  const hosts = f.measured.blockedHosts.length
    ? `<p class="muted">Blocked by the sandbox: ${esc(f.measured.blockedHosts.join(", "))}</p>`
    : "";

  return tab(
    "friction",
    `<div class="chips">${(f.lines.length ? f.lines : ["nothing measured"]).map((l) => `<span class="chip">${esc(l)}</span>`).join("")}${f.reported.length ? `<span class="chip">${f.reported.length} reported</span>` : ""}</div>${hosts}<ul class="friction">${collapsed(
      f.reported,
    )
      .map(([e, i, n]) =>
        frictionEntry(
          c.at,
          f.item,
          n > 1 ? { ...e, text: `${e.text} (reported ${n} times)` } : e,
          i,
          false,
        ),
      )
      .join("")}</ul>`,
  );
}

// Across items, grouped by kind, so the same missing doc reported five times stands out. This factory's items only.
async function frictionView() {
  openId = null;
  frictionOpen = true;

  const { items } = await (await fetch("/api/friction")).json();
  const byKind = new Map();

  for (const f of items)
    f.reported.forEach((e, i) =>
      byKind.set(e.kind, [...(byKind.get(e.kind) ?? []), { f, e, i }]),
    );

  const groups = [...byKind].sort((a, b) => b[1].length - a[1].length);

  document.getElementById("drawer-body").innerHTML = `
    <div class="top"><div><div class="eyebrow">friction across ${items.length} item${items.length === 1 ? "" : "s"}</div>
<h2>What slowed the agents down</h2></div>
<button class="close" onclick="closeCard()" aria-label="Close">${ICON("M6 6l12 12M18 6L6 18")}</button></div>
    <div class="content">
<div class="why">Reported by the agents, grouped by kind. A report is a lead, not a fact; each item's card has Flowline's own measurements. Nothing is fixed until you click.</div>
${groups.map(([kind, list]) => `<h3>${esc(kind)} · ${list.length}</h3><ul class="friction">${list.map(({ f, e, i }) => frictionEntry("", f.item, e, i, true)).join("")}</ul>`).join("") || '<p class="muted">Nothing reported yet.</p>'}
    </div>`;
  document.getElementById("actions").innerHTML = "";
  document.getElementById("overlay").className = "open";
}

async function frictionPost(at, item, i, action, body = {}) {
  const r = await fetch(
    `${at}/api/friction/${encodeURIComponent(item)}/${i}/${action}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );

  const data = await r.json().catch(() => ({}));

  if (!r.ok) return showError(data.error ?? r.statusText);

  await refresh();

  if (frictionOpen) frictionView();
  else if (openId) openCard(openId);

  if (data.id) alert(`Created work item ${data.id}. It is under Items.`);
}

// The exact issue text first, stripped of project content; you can edit it. Created only on the click below.
async function issuePreview(at, item, i) {
  const r = await fetch(
    `${at}/api/friction/${encodeURIComponent(item)}/${i}/issue`,
  );

  const data = await r.json().catch(() => ({}));

  if (!r.ok) return showError(data.error ?? r.statusText);

  openId = null;
  frictionOpen = false;
  document.getElementById("drawer-body").innerHTML = `
    <div class="top"><div><div class="eyebrow">an issue for Flowline</div>
<h2>Send this friction to Flowline</h2></div>
<button class="close" onclick="closeCard()" aria-label="Close">${ICON("M6 6l12 12M18 6L6 18")}</button></div>
    <div class="content">
<div class="why">This exact text becomes an issue on <code>smudgy-g/flowline</code>, created with your <code>gh</code> login. Paths, code and quoted text were taken out; read it and remove anything else about your project.</div>
<label class="field">Title<input id="issue-title" value="${esc(data.title)}" autocomplete="off"></label>
<label class="field">Body<textarea id="issue-body" rows="16">${esc(data.body)}</textarea></label>
    </div>`;
  document.getElementById("actions").innerHTML =
    `<button class="btn outline" onclick="closeCard()">Cancel</button><button class="btn primary" onclick="sendIssue('${esc(at)}', '${esc(item)}', ${i})">Create issue</button>`;
  document.getElementById("overlay").className = "open";
}

async function sendIssue(at, item, i) {
  const done = await post(
    `${at}/api/friction/${encodeURIComponent(item)}/${i}/issue`,
    {
      title: document.getElementById("issue-title").value,
      body: document.getElementById("issue-body").value,
    },
  );

  if (done?.url) alert(`Issue created: ${done.url}`);
}

function showTab(name) {
  openTab = name;
  document
    .querySelectorAll(".tabs [data-tab]")
    .forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
  document
    .querySelectorAll("[data-panel]")
    .forEach((p) => (p.hidden = p.dataset.panel !== name));
}

function closeCard() {
  frictionOpen = false;
  openId = null;
  document.getElementById("overlay").className = "";
}

document.addEventListener("keydown", (e) => e.key === "Escape" && closeCard());

// Only this board's own cards: a tunnelled peer's worktree is on another machine.
const EDITOR = "{{editor}}" === "1";

async function openEditor() {
  const r = await fetch(`/api/editor/${opened().issue}`, { method: "POST" });

  if (!r.ok)
    showError((await r.json().catch(() => ({}))).error ?? r.statusText);
}

// The changed files' +/− counts; the diff itself opens on its own page (diff.html).
async function loadDiff(c) {
  const text = await (await fetch(`${c.at}/api/diff/${c.issue}`)).text();

  for (const f of text.split(/^(?=diff --git )/m)) {
    const name = (f.match(/^\+\+\+ b\/(.+)$/m) ??
      f.match(/^--- a\/(.+)$/m) ??
      [])[1];

    const body = f.slice(f.indexOf("\n@@")).split("\n");

    document
      .getElementById(`stat-${name}`)
      ?.insertAdjacentHTML(
        "afterbegin",
        `<span class="plus">+${body.filter((l) => l.startsWith("+")).length}</span><span class="minus">−${body.filter((l) => l.startsWith("-")).length}</span>`,
      );
  }
}

async function act(action) {
  const c = opened();
  const why = document.getElementById("why")?.value;

  if (action === "reject" && !why?.trim()) {
    showError("Say why it goes back; the coder reads it.");
    document.getElementById("why")?.focus();
    return;
  }

  const body = {
    token: c.token,
    action,
    why,
    summary: document.getElementById("summary")?.value,
    tests: document.getElementById("tests")?.value,
    design: document.getElementById("design")?.value,
    parts: document.getElementById("parts")?.value,
    baseline: action === "approve-latest-uat" ? c.newerUat?.head : undefined,
    to: document.getElementById("send-to")?.value,
    checkFiles:
      action === "edit-check"
        ? Object.fromEntries(
            [...document.querySelectorAll("[data-check-file]")].map((t) => [
              t.dataset.checkFile,
              t.value,
            ]),
          )
        : undefined,
  };

  await post(`${c.at}/api/act/${c.issue}`, body);
}

async function startItem(at, item) {
  await post(`${at}/api/start/${encodeURIComponent(item)}`, {});
}

// A card's buttons: its Now box and its footer.
const ACTION_BUTTONS = "#now-actions button, #actions button";

async function openGithubPr() {
  const c = opened();
  const tab = window.open("", "_blank"); // Open synchronously so popup blockers do not swallow the PR.

  if (tab) tab.opener = null;

  document.querySelectorAll(ACTION_BUTTONS).forEach((b) => (b.disabled = true));

  try {
    const response = await fetch(
      `${c.at}/api/github-pr/${encodeURIComponent(c.issue)}`,
      { method: "POST" },
    );

    const result = await response.json();

    if (!response.ok) throw new Error(result.error ?? response.statusText);

    if (tab) tab.location.href = result.url;
    else window.location.href = result.url;

    refresh();
  } catch (error) {
    tab?.close();
    showError(error.message);
  } finally {
    document
      .querySelectorAll(ACTION_BUTTONS)
      .forEach((b) => (b.disabled = false));
  }
}

async function post(url, body) {
  document.querySelectorAll(ACTION_BUTTONS).forEach((b) => (b.disabled = true));

  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    showError((await res.json().catch(() => ({}))).error ?? res.statusText);
    document
      .querySelectorAll(ACTION_BUTTONS)
      .forEach((b) => (b.disabled = false));
    return false;
  }

  closeCard();
  refresh();
  return res.json().catch(() => ({}));
}

function showError(message) {
  document.querySelector("#overlay .error")?.remove();
  (
    document.getElementById("now-actions") ?? document.getElementById("actions")
  ).insertAdjacentHTML("beforeend", `<div class="error">${esc(message)}</div>`);
}

refresh();
setInterval(refresh, 5000);
setInterval(loadLog, 3000);
