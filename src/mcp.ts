// `flowline mcp`: an MCP server over stdio (newline-delimited JSON-RPC 2.0, MCP 2025-06-18) for the developer's own
// agent: it reads the project's knowledge, checks a draft work item and files a ready one through the tracker
// (docs/spec-agent-knowledge.md, section 6; docs/mcp.md). stdout carries only protocol messages; anything else
// goes to stderr.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { z } from "zod";
import { config } from "./config.ts";
import { realOps } from "./ops.ts";
import {
  ADR_DIR,
  adrMeta,
  CONTEXT_PATH,
  docsSection,
  itemTemplate,
  parsePrimitives,
  PRIMITIVES_PATH,
  PRIMITIVES_USE,
  isStack,
  readiness,
} from "./rules.ts";
import { tracker } from "./tracker.ts";

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

const INSTRUCTIONS =
  "Flowline is the software factory for this repository: the developer defines the work, Flowline proves it (sandbox, checks, review, acceptance, human approval). Before drafting a work item, read the project's decisions (ADRs) and primitives catalog with read_docs, and follow them: reuse a listed primitive rather than writing a new one. Fill the template from read_template, and run check_item on the draft. Create an item with create_item only when the developer asked for it, once check_item says it is ready; the tracker files it, never write .factory/items yourself.";

/** The base branch's knowledge, pinned like the runs read it. */
const knowledge = () =>
  realOps.knowledge(config.base).catch((e: Error) => {
    if (/not a valid object name|invalid object name/i.test(e.message))
      throw new Error(
        `No local branch ${config.base}, which the docs are read from: fetch it (git fetch origin ${config.base}:${config.base}) or set base in .factory/config.json`,
      );

    throw e;
  });

/** The tracker create_item files through; a test swaps it for a fake. */
export const using = { tracker };

const unready = (missing: string[]) =>
  `The item is not ready:\n${missing.map((m) => `  - ${m}`).join("\n")}`;

type Tool<S extends z.ZodType = z.ZodType> = {
  description: string;
  input: S;
  run: (args: z.infer<S>) => Promise<string> | string;
};

const tool = <S extends z.ZodType>(t: Tool<S>) => t as unknown as Tool;

/** The tools, by name. A thrown error is reported to the agent as a failed call. */
export const tools: Record<string, Tool> = {
  read_docs: tool({
    description: `The project's knowledge on the base branch: its terms (${CONTEXT_PATH}), its primitives catalog (${PRIMITIVES_PATH}: building blocks to reuse) and its decisions (ADRs in ${ADR_DIR}: number, title, status). Pass adr (a number or file name) to read one ADR in full.`,
    input: z.object({
      adr: z
        .union([z.number().int(), z.string()])
        .optional()
        .describe("An ADR's number (4 or 0004) or file name"),
    }),
    async run({ adr }) {
      const known = await knowledge();

      if (adr !== undefined) {
        const wanted = String(adr).padStart(4, "0");

        const found = known.adrs.find(
          ({ name }) => name === adr || name.startsWith(`${wanted}-`),
        );

        if (!found)
          throw new Error(`no ADR ${adr} in ${ADR_DIR} on ${config.base}`);

        return found.text;
      }

      const catalog = parsePrimitives(known.primitives ?? "");

      const adrs = known.adrs.map((a) => {
        const { title, status } = adrMeta(a);
        const number = a.name.split("-")[0];
        return `- ${title.startsWith(number) ? title : `${number}: ${title}`} (${status || "no status"})`;
      });

      return [
        docsSection(known, PRIMITIVES_USE.code),
        !known.context?.trim() &&
          `No ${CONTEXT_PATH} yet: run \`flowline setup docs\`.`,
        !known.primitives?.trim() &&
          `No ${PRIMITIVES_PATH} yet: run \`flowline setup docs\`.`,
        "error" in catalog &&
          `${PRIMITIVES_PATH} is invalid: ${catalog.error}`,
        adrs.length
          ? `## The project's decisions (${ADR_DIR} on ${config.base})\nRead one in full with read_docs { adr }. Follow the accepted ones; a superseded one points at its successor.\n\n${adrs.join("\n")}`
          : `No ADRs in ${ADR_DIR} yet.`,
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  }),

  read_template: tool({
    description:
      "The template to fill: item (a work item's body), stack (a feature split into PRs in order) or adr (a decision record, written only from a decision the developer made).",
    input: z.object({ kind: z.enum(["item", "stack", "adr"]) }),
    async run({ kind }) {
      if (kind === "adr") return (await knowledge()).adrTemplate;

      return `The work item's body, in Markdown; its title is separate. Acceptance is one \`- \` line per observable fact. Lane is \`fast lane\` or \`standard\`.${kind === "stack" ? " Each PR is a `####` heading under PRs in order with its own `#####` sections (any it omits but Acceptance are the stack's); `(by hand)` after a PR's title marks one the developer does." : ""}\n\n${itemTemplate(kind === "stack")}`;
    },
  }),

  check_item: tool({
    description:
      "Is a draft work item (or stack) ready to start? Returns ready, or each missing or invalid section, as `flowline check` does. Read-only.",
    input: z.object({
      title: z.string(),
      body: z.string().describe("The item's Markdown body"),
    }),
    run({ title, body }) {
      const missing = readiness({ title, body });

      return missing.length ? unready(missing) : "The item is ready";
    },
  }),

  create_item: tool({
    description:
      "Files a work item (or a stack: a body with ### PRs in order) through the project's tracker, as the board's New item does, and returns its id. Only for an item the developer asked for, after check_item says it is ready; one that is not ready is refused and nothing is created.",
    input: z.object({
      title: z.string(),
      body: z
        .string()
        .describe("The item's Markdown body, as read_template gives it"),
    }),
    async run({ title, body }) {
      const missing = [
        ...(title.trim() ? [] : ["A title is required"]),
        ...readiness({ title, body }),
      ];

      if (missing.length) throw new Error(unready(missing));

      const { id } = await using.tracker.create("task", {
        title: title.trim(),
        body: body.trim(),
      });

      return isStack(body)
        ? `Created stack ${id}. Start it from the board.`
        : `Created item ${id}. Start it from the board, or with \`flowline start ${id}\`.`;
    },
  }),
};

type Message = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const text = (t: string, isError = false) => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError } : {}),
});

/** One JSON-RPC message in, its response out; undefined for a notification (or a response from the client). */
export async function handle(message: Message): Promise<object | undefined> {
  if (message?.id === undefined || !message.method) return undefined;

  const reply = (result: object) => ({ jsonrpc: "2.0", id: message.id, result });

  const error = (code: number, msg: string) => ({
    jsonrpc: "2.0",
    id: message.id,
    error: { code, message: msg },
  });

  switch (message.method) {
    case "initialize": {
      const asked = message.params?.protocolVersion;

      return reply({
        protocolVersion: VERSIONS.includes(asked as string)
          ? asked
          : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "flowline", version },
        instructions: INSTRUCTIONS,
      });
    }

    case "ping":
      return reply({});

    case "tools/list":
      return reply({
        tools: Object.entries(tools).map(([name, t]) => ({
          name,
          description: t.description,
          inputSchema: z.toJSONSchema(t.input),
        })),
      });

    case "tools/call": {
      const name = String(message.params?.name);
      const t = Object.hasOwn(tools, name) ? tools[name] : undefined;

      if (!t) return error(-32602, `Unknown tool: ${name}`);

      const args = t.input.safeParse(message.params?.arguments ?? {});

      if (!args.success)
        return reply(text(`Invalid arguments: ${z.prettifyError(args.error)}`, true));

      try {
        return reply(text(await t.run(args.data)));
      } catch (e) {
        return reply(text((e as Error).message, true));
      }
    }

    default:
      return error(-32601, `Method not found: ${message.method}`);
  }
}

/** Serves stdin to stdout until stdin closes. */
export async function serve() {
  // Nothing but protocol on stdout, whatever a reused helper prints.
  console.log = console.error;

  const send = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);

  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;

    let message: Message;

    try {
      message = JSON.parse(line);
    } catch {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      continue;
    }

    const response = await handle(message);

    if (response) send(response);
  }
}
