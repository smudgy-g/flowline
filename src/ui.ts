// The setup commands' terminal output: @clack/prompts on a terminal, plain lines anywhere else (tests, pipes,
// `--yes`), where nothing spins and nothing asks.
import * as p from "@clack/prompts";
import { spawnSync } from "node:child_process";
import { styleText } from "node:util";

let assumed = false;
let open = 0;
let spin: ReturnType<typeof p.spinner> | undefined;
let doing = "";

/** `--yes`: every question answers itself yes, and nothing is interactive. */
export const assumeYes = () => {
  assumed = true;
};

export const interactive = () =>
  !assumed && Boolean(process.stdin.isTTY && process.stdout.isTTY);

const end = () => {
  spin?.stop(doing);
  spin = undefined;
};

/** A command's first line; a command run from inside another (setup's steps) is a step of it. */
export function intro(title: string) {
  end();

  if (!interactive()) console.log(open ? `\n${title}` : title);
  else if (open) p.log.step(title);
  else p.intro(title);

  open++;
}

export function outro(text: string) {
  end();
  open--;

  if (!interactive()) console.log(text);
  else if (open) p.log.message(text);
  else p.outro(text);
}

/** Starts a spinner (a plain line without a terminal); `progress` updates it, and the next line ends it. */
export function working(text: string) {
  end();

  if (!interactive()) return console.log(text);

  doing = text;
  spin = p.spinner();
  spin.start(text);
}

/** One line under the spinner, cut to the terminal's width so redrawing it does not wrap. */
export const progress = (text: string) =>
  spin
    ? spin.message(text.slice(0, (process.stdout.columns || 80) - 6))
    : console.log(`    ${text}`);

const line =
  (symbol: string, color: Parameters<typeof styleText>[0]) =>
  (text: string) => {
    end();

    if (interactive())
      p.log.message(text, { symbol: styleText(color, symbol) });
    else console.log(`  ${symbol} ${text}`);
  };

export const ok = line("✓", "green");
export const fail = line("✗", "red");
export const warn = line("!", "yellow");

export function info(text: string) {
  end();

  if (interactive()) p.log.info(text);
  else console.log(text);
}

/** A boxed block, wrapped by words to the terminal on one. */
export function note(body: string, title: string) {
  end();

  if (interactive()) p.note(body, title);
  else console.log(`\n${title}\n${body}\n`);
}

/** A yes/no question, default yes unless `initialValue` says no. `--yes` answers yes; no terminal answers no. */
export async function yesNo(message: string, initialValue = true) {
  if (assumed) return true;

  if (!interactive()) return false;

  end();
  return (await p.confirm({ message, initialValue })) === true;
}

/** One of `options`. No terminal, or `--yes`, asks nothing: undefined. */
export async function choose<T extends string>(
  message: string,
  options: p.Option<T>[],
) {
  if (!interactive()) return undefined;

  end();
  const choice = await p.select({ message, options });
  return p.isCancel(choice) ? undefined : (choice as T);
}

/** Write, view the full text (in $PAGER if set) and ask again, or cancel. `--yes` writes; no terminal cancels. */
export async function writeOrView(message: string, full: string) {
  if (assumed) return true;

  if (!interactive()) return false;

  end();

  for (;;) {
    const choice = await p.select({
      message,
      options: [
        { value: "write", label: "Write" },
        { value: "view", label: "View full proposal" },
        { value: "cancel", label: "Cancel" },
      ],
    });

    if (choice !== "view") return choice === "write";

    if (process.env.PAGER)
      spawnSync(process.env.PAGER, {
        shell: true,
        input: full,
        stdio: ["pipe", "inherit", "inherit"],
      });
    else console.log(full);
  }
}
