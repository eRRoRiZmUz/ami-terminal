// Checks the real app from the inside. test/selftest.sh starts it and reads the report.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { leaves } from "./layout";
import { closePanes, hud, launch, newTab, refreshInfo, run, save, tab, ultron } from "./main";
import type { Pane } from "./pane";
import { t } from "./i18n";
import { THEMES } from "./saved";
import { expandHome } from "./util";

type Report = Record<string, { ok: boolean; seen: unknown }>;
const report: Report = {};

/** Lets the page work and comes back. Unlike a timer it isn't slowed down while the window is covered. */
const turn = () =>
  new Promise<void>((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => (port1.close(), done());
    port2.postMessage(0);
  });
async function sleep(ms: number) {
  for (const end = performance.now() + ms; performance.now() < end; ) await turn();
}

const pane = () => tab()!.active;
const panes = () => leaves(tab()!.root);

function screen(p = pane()): string {
  const b = p.term.buffer.active;
  let text = "";
  // The end is enough, and reading all 10,000 lines would itself hold up the page.
  for (let i = Math.max(0, b.length - 100); i < b.length; i++) {
    const line = b.getLine(i)!;
    text += (line.isWrapped ? "" : "\n") + line.translateToString(true);
  }
  return text.trim();
}

async function until(what: string, ok: () => unknown, ms = 10_000) {
  const end = performance.now() + ms;
  while (!(await ok())) {
    if (performance.now() > end) throw new Error(`waited too long for ${what}. Screen: ${screen().trimEnd().slice(-300)}`);
    await sleep(20);
  }
}

const type = (text: string, p = pane()) => p.term.input(text);
async function command(text: string, expected: RegExp, p = pane(), ms?: number) {
  type(text + "\r", p);
  await until(String(expected), () => expected.test(screen(p)), ms);
}
const shellReady = async (p = pane()) => {
  await until("shell", () => p.id);
  await command("echo READY$((1+1))", /^READY2/m, p);
};

async function check(name: string, test: () => Promise<unknown>) {
  try {
    report[name] = { ok: true, seen: (await test()) ?? null };
  } catch (e) {
    report[name] = { ok: false, seen: String(e) };
    type("\x03\r");
    await sleep(300);
  }
}

function must(ok: unknown, seen: unknown) {
  if (!ok) throw new Error(JSON.stringify(seen));
  return seen;
}

/** Runs `work` and gives the longest time the page could not react. */
async function longestStall(work: () => Promise<unknown>) {
  let last = performance.now();
  let worst = 0;
  const gaps: number[] = [];
  let measuring = true;
  void (async () => {
    while (measuring) {
      await turn();
      const now = performance.now();
      gaps.push(now - last);
      worst = Math.max(worst, now - last);
      last = now;
    }
  })();
  const began = performance.now();
  await work();
  measuring = false;
  return { longestStallMs: Math.round(worst), over50ms: gaps.filter((g) => g > 50).length, tookMs: Math.round(performance.now() - began) };
}

function paste(text: string) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  pane().term.textarea!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}

const dialogButton = (primary: boolean) =>
  document.querySelector<HTMLButtonElement>(`dialog[open] .buttons button${primary ? ".primary" : ":not(.primary)"}`);

async function fullScreen(start: string, ready: RegExp, quit: string) {
  type(start + "\r");
  await until(`${start} in the alternate screen`, () => pane().term.buffer.active.type === "alternate" && ready.test(screen()));
  const seen = screen().trimEnd().slice(0, 80);
  type(quit);
  await until(`${start} to end`, () => pane().term.buffer.active.type === "normal");
  await shellReady();
  return seen;
}

async function core() {
  await check("shell starts", () => shellReady());
  await check("environment", async () => {
    await command("env | grep -cE '^(VSCODE|CLAUDE|TERM_SESSION|npm_)'; echo $TERM_PROGRAM ${LANG}:end", /^Ami .*:end/m);
    const text = screen();
    return must(/^0\nAmi \S+UTF-8:end/m.test(text), text.match(/^\d+\nAmi.*/m)?.[0]);
  });
  await check("cyrillic", async () => {
    await command("echo 'Өглөө Үүр' | tr -d ' ' | xxd -p", /^d3a8d0b3d0bbd3a9d3a9d2aed2afd180/m);
    await command("echo Өглөө Үүр", /^Өглөө Үүр$/m);
    const t = pane().term;
    let y = 0;
    while (t.buffer.active.getLine(y)!.translateToString(true) !== "Өглөө Үүр") y++;
    t.select(0, y, 9);
    const copied = t.getSelection();
    t.clearSelection();
    return must(copied === "Өглөө Үүр", copied);
  });
  await check("wide characters", async () => {
    await command("printf '\\n漢字😀|e\\n'", /^漢字😀\|e$/m);
    const b = pane().term.buffer.active;
    for (let y = 0; y < b.length; y++) {
      const line = b.getLine(y)!;
      if (line.translateToString(true) !== "漢字😀|e") continue;
      return must(line.getCell(6)?.getChars() === "|" && line.getCell(0)?.getWidth() === 2, "bar in column 6");
    }
    throw new Error("line not found");
  });
  await check("bracketed paste", async () => {
    await command("clear", /^\$$/);
    paste("echo first$((40+2))\necho өөр$((40+3)) 'x\x1b[201~'\necho last$((40+4))");
    await sleep(500);
    must(!/^(first42|өөр43)/m.test(screen()), `ran before Enter: ${screen()}`);
    type("\r");
    await until("all lines", () => /^first42$/m.test(screen()) && /^last44$/m.test(screen()));
    return screen().trim();
  });
  await check("vim", async () => {
    const seen = await fullScreen("vim -u NONE -n $AMI_TEST_DIR/note.txt", /note\.txt|~/, "iӨглөөний мэнд\x1b:wq\r");
    await command("cat $AMI_TEST_DIR/note.txt", /^Өглөөний мэнд$/m);
    return seen;
  });
  await check("less", () => fullScreen("seq 1 500 | less", /^1\n2\n3/, "q"));
  await check("htop or top", async () => {
    await command("clear; which htop || echo no-htop", /^(no-htop|\/.*htop)/m);
    if (/^\/.*htop/m.test(screen())) return fullScreen("htop", /CPU|Mem|Load/, "q");
    type("top\r");
    await until("top", () => /Processes:/.test(screen()) && /PID/.test(screen()));
    type("q");
    await shellReady();
    return "top (htop is not installed)";
  });
  await check("password prompt", async () => {
    await command("clear; ssh-keygen -y -f $AMI_TEST_DIR/locked", /passphrase.*: *$/);
    type("hidden-word\r");
    await until("public key", () => /^ssh-ed25519 /m.test(screen()));
    return must(!screen().includes("hidden-word"), "typed text stayed hidden");
  });
  await check("ssh", async () => {
    await command("clear; ${=AMI_TEST_SSH}", /\$$/);
    await command("echo in-$SSH_TTY", /^in-\/dev\/tty/m);
    const size = `${pane().term.rows} ${pane().term.cols}`;
    await command("stty size", new RegExp(`^${size}$`, "m"));
    type("exit\r");
    await until("end of ssh", () => /closed\./.test(screen()));
    return `remote size ${size}`;
  });
  await check("split and resize", async () => {
    const first = pane();
    const before = first.term.cols;
    run("splitRight");
    await shellReady();
    await sleep(200);
    const size = `${first.term.rows} ${first.term.cols}`;
    await command("clear; stty size", new RegExp(`^${size}$`, "m"), first);
    run("left");
    must(pane() === first, "focus did not move left");
    run("right");
    run("close");
    await until("pane closed", () => panes().length === 1);
    await sleep(200);
    return must(first.term.cols === before, { before, half: size, after: first.term.cols });
  });
  await check("asks before closing a running program", async () => {
    newTab();
    await shellReady();
    const p = pane();
    type("sleep 300\r");
    await until("sleep", async () => (await refreshInfo(), p.running === "sleep"));
    const kept = closePanes([p]);
    await until("question", () => dialogButton(false));
    const question = document.querySelector("dialog label")!.textContent;
    dialogButton(false)!.click();
    must((await kept) === false && pane() === p, "closed after Cancel");
    const gone = closePanes([p]);
    await until("question", () => dialogButton(true));
    dialogButton(true)!.click();
    must(await gone, "not closed");
    return question;
  });
  await check("20 tabs leave no process", async () => {
    const before = (await refreshInfo()).length;
    const opened: Pane[] = [];
    for (let i = 0; i < 20; i++) {
      newTab();
      opened.push(pane());
      await until("shell", () => pane().id);
    }
    await shellReady();
    type("sleep 301 &\rsleep 302\r");
    await until("sleep", async () => (await refreshInfo(), pane().running === "sleep"));
    const pids = (await refreshInfo()).filter((i) => opened.some((p) => p.id === i.id)).map((i) => i.pid);
    must(pids.length === 20, pids);
    const all = closePanes(opened);
    await until("question", () => dialogButton(true));
    dialogButton(true)!.click();
    await all;
    await until("shells to end", async () => (await refreshInfo()).length === before);
    await command(`clear; ps -o pid= -p ${pids.join(",")} | wc -l | tr -d ' '; pgrep -f 'sleep 30[012]' | wc -l | tr -d ' '; echo end`, /^\d+\n\d+\nend/m);
    const left = screen().match(/^(\d+)\n(\d+)\nend/m)!;
    return must(left[1] === "0" && left[2] === "0", { shells: pids.length, shellsLeft: left[1], sleepsLeft: left[2] });
  });
  await check("idle page", () => longestStall(() => sleep(2000)));
  await check("100,000 lines", async () => {
    const line = "Мөр бүрд 0123456789 abcdefghijklmnopqrstuvwxyz өнгөтэй \\033[36mтекст\\033[0m";
    const r = await longestStall(() =>
      command(`clear; awk 'BEGIN { for (i = 1; i <= 100000; i++) print i, "${line}" }'; echo LINES$((1+1))`, /^LINES2/m, pane(), 60_000));
    const b = pane().term.buffer.active;
    const numbers = Array.from({ length: b.length }, (_, y) => parseInt(b.getLine(y)!.translateToString())).filter((n) => n > 0);
    const whole = numbers.length > 9900 && numbers.at(-1) === 100_000 && numbers.every((n, i) => !i || n === numbers[i - 1] + 1);
    return must(whole && r.longestStallMs < 100, { ...r, keptLines: numbers.length, last: numbers.at(-1), inOrder: whole });
  });
  await check("Ctrl+C stops endless output", async () => {
    type("yes\r");
    await sleep(1500);
    const began = performance.now();
    type("\x03");
    await command("echo STOPPED$((1+1))", /^STOPPED2/m);
    return `${Math.round(performance.now() - began)} ms`;
  });
  // What the second run looks for.
  await check("layout to restore", async () => {
    await command("clear; mkdir -p $AMI_TEST_DIR/Төсөл; cd $AMI_TEST_DIR/Төсөл; pwd", /^\/.*Төсөл$/m);
    run("splitDown");
    await shellReady();
    await command("cd /usr/bin; pwd", /^\/usr\/bin$/m);
    newTab();
    await shellReady();
    await refreshInfo();
    await save();
    run("prevTab");
    return panes().map((p) => p.cwd);
  });
}

async function restore() {
  await check("tabs came back", async () => {
    must(document.querySelectorAll(".tab").length === 2, "wrong number of tabs");
    run("tab1");
    must(panes().length === 2, "split is missing");
    for (const p of panes()) await shellReady(p);
    await command("pwd", /Төсөл$/m, panes()[0]);
    await command("pwd", /^\/usr\/bin$/m, panes()[1]);
    return panes().map((p) => p.cwd);
  });
  await check("window size came back", async () => must(Math.abs(innerWidth - 1120) < 3, [innerWidth, innerHeight]));
  await check("asks before quitting", async () => {
    type("sleep 303\r");
    await until("sleep", async () => (await refreshInfo(), pane().running === "sleep"));
    void getCurrentWindow().close();
    await until("question", () => dialogButton(false));
    const question = document.querySelector("dialog label")!.textContent;
    dialogButton(false)!.click();
    await sleep(500); // still here after Cancel
    void getCurrentWindow().close();
    await until("question", () => dialogButton(true));
    return question;
  });
}

const marks = () => pane().marks;
const last = () => marks().list.at(-1)!;
/** Runs a command to its end and gives its mark. */
async function marked(text: string, p = pane()) {
  const before = p.marks.list.at(-1);
  type(text + "\r", p);
  await until(`the mark of ${text}`, () => p.marks.atPrompt && p.marks.list.at(-1) !== before && p.marks.list.at(-1)?.code !== undefined);
  return p.marks.list.at(-1)!;
}
/** Every mark stands on the line with its command. */
function inPlace(p = pane()) {
  const b = p.term.buffer.normal;
  const wrong = p.marks.list.filter((c) => {
    let text = "";
    for (let y = c.at.line; y < c.at.line + 8; y++) text += b.getLine(y)?.translateToString(y === c.at.line + 7) ?? "";
    return !text.includes(c.text.split("\n")[0].slice(0, 60)) && !b.getLine(c.at.line)?.translateToString(true).includes(c.text.slice(0, 8));
  });
  return must(!wrong.length && p.marks.list.length > 0, wrong.length ? wrong.map((c) => [c.text, b.getLine(c.at.line)?.translateToString(true)]) : `${p.marks.list.length} marks`);
}
const press = (key: string) =>
  pane().term.textarea!.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, keyCode: { ArrowRight: 39, ArrowLeft: 37, End: 35 }[key], bubbles: true, cancelable: true }));
const suggested = (text: string) => until(`suggestion ${text}`, () => pane().ghost.accepted === text);
const noSuggestion = async (why: string) => {
  await sleep(500);
  must(pane().ghost.accepted === "", `${why}: ${pane().ghost.accepted}`);
};
const dropLine = async () => {
  type("\x05\x15"); // to the end, delete the line
  await sleep(200);
};

/** Marks and suggestions, in zsh and in bash. test/selftest.sh writes the shells' settings and history. */
async function shell() {
  const count = () => marks().list.length;
  await check("the user's own settings come first", async () => {
    await until("prompt", () => marks().atPrompt);
    await marked("true");
    return must(/hook 0\s*\n.*ӨМНӨХ> true$/m.test(screen()), screen().slice(-200));
  });
  await check("exit codes", async () => {
    const codes = [];
    for (const c of ["true", "false", "(exit 7)", "nosuchcommand", "printf 'no newline'"]) codes.push((await marked(c)).code);
    must(marks().output(last()) === "no newline", marks().output(last()));
    must(/hook 7\s*$/m.test(screen()), "the user's hook lost $?");
    return must(codes.join() === "0,1,7,127,0", codes.join());
  });
  await check("folder", async () => {
    await marked('mkdir -p "$HOME/Миний төсөл #1/src"; cd "$HOME/Миний төсөл #1"');
    return must(pane().cwd.endsWith("/Миний төсөл #1"), pane().cwd.split("/").pop());
  });
  await check("several lines are one command", async () => {
    const before = count();
    type('echo "нэг\r');
    await sleep(300);
    const c = await marked('хоёр; 100%"');
    return must(count() === before + 1 && c.text === 'echo "нэг\nхоёр; 100%"' && marks().output(c) === "нэг\nхоёр; 100%", c.text);
  });
  await check("Ctrl+C", async () => {
    type("sleep 304\r");
    await until("sleep", async () => (await refreshInfo(), pane().running === "sleep"));
    must(last().code === undefined && !marks().atPrompt, "not shown as running");
    type("\x03");
    await until("the end", () => marks().atPrompt);
    const [code, before] = [last().code, count()];
    type("echo half\x03");
    await sleep(500);
    return must(code === 130 && count() === before && marks().atPrompt, { code, added: count() - before });
  });
  await check("vim in between", async () => {
    const before = count();
    type("vim -u NONE -n note.txt\r");
    await until("vim", () => pane().term.buffer.active.type === "alternate");
    type("iүг\x1b:wq\r");
    await until("the end of vim", () => marks().atPrompt);
    must(count() === before + 1 && last().code === 0, [count(), before, last().code]);
    return inPlace();
  });
  await check("nested shell", async () => {
    const before = count();
    type((marks().shell === "zsh" ? "/bin/zsh -f" : "/bin/bash --noprofile --norc") + "\r");
    await sleep(700);
    type("false\r");
    await sleep(300);
    type("echo Өг");
    await noSuggestion("in a nested shell");
    type("\x15exit 3\r");
    await until("the outer shell", () => marks().atPrompt);
    return must(count() === before + 1 && last().code === 3, { added: count() - before, code: last().code });
  });
  await check("resize", async () => {
    await marked(`echo ${"урт мөр ".repeat(30)}`);
    const seen = [inPlace()];
    const first = pane();
    run("splitRight");
    await until("second shell", () => marks().atPrompt);
    await sleep(500);
    await marked("false", first);
    seen.push(inPlace(first));
    run("close");
    await until("one pane", () => panes().length === 1);
    await sleep(500);
    await marked("echo wide");
    return [...seen, inPlace()];
  });
  await check("clear", async () => {
    type("clear\r");
    await sleep(500);
    const left = count();
    await marked("false");
    const seen = [left, inPlace()];
    run("clear");
    must(count() === 0, "marks stayed after clearing");
    await marked("echo after");
    seen.push(inPlace());
    type("\x0c");
    await sleep(300);
    await marked("echo again");
    seen.push(inPlace());
    return must(count() >= 1 && last().text === "echo again", seen);
  });
  await check("jump and card", async () => {
    await marked("seq 1 200");
    await marked("false");
    run("prevCommand");
    run("prevCommand");
    await sleep(500);
    const card = document.querySelector<HTMLElement>(".pane .card:not([hidden])");
    // Needs drawing, which stops while the screen is locked.
    const seen = { card: card?.textContent ?? null, dots: document.querySelectorAll(".dot").length, page: document.visibilityState, rows: marks().output(marks().list.at(-2)!).split("\n").length };
    marks().close();
    pane().term.focus();
    pane().term.scrollToBottom();
    return must(seen.rows === 200 && (seen.page === "hidden" || seen.card), seen);
  });
  await check("suggestion from history", async () => {
    type("echo Өг");
    await suggested("лөөний мэнд");
    press("ArrowRight");
    must(pane().ghost.accepted === "", "still there");
    const c = await marked("");
    return must(c.text === "echo Өглөөний мэнд" && marks().output(c) === "Өглөөний мэнд", c.text);
  });
  await check("cursor in the middle of the line", async () => {
    type("echo Өглөө");
    await suggested("ний мэнд");
    for (let i = 0; i < 3; i++) press("ArrowLeft");
    await noSuggestion("in the middle");
    press("ArrowRight");
    type("X");
    await noSuggestion("after typing in the middle");
    const c = await marked("");
    return must(c.text === "echo ӨглXөө" || marks().output(c) === "ӨглXөө", marks().output(c));
  });
  await check("fast typing never mixes a suggestion in", async () => {
    const wrong = [];
    for (let i = 0; i < 25; i++) {
      type("echo Ө");
      await sleep(i * 3);
      type("г");
      press("ArrowRight"); // before the shell answered: just an arrow
      type("!");
      await sleep(120);
      const c = await marked("");
      if (!["Өг!", "Өглөөний мэнд!"].includes(marks().output(c))) wrong.push(marks().output(c));
    }
    return must(!wrong.length, wrong);
  });
  await check("files, branches, scripts", async () => {
    await marked("git init -q . && git -c user.name=a -c user.email=a@b commit -q --allow-empty -m x && git branch feature/нэвтрэх");
    await marked(`printf '{"scripts":{"serve-all":"x"}}' > package.json; touch Өгөгдөл.csv`);
    for (const [line, rest] of [["wc Өгө", "гдөл.csv"], ["cd sr", "c/"], ["git switch fea", "ture/нэвтрэх"], ["npm run ser", "ve-all"]]) {
      type(line);
      await suggested(rest);
      await dropLine();
      must(pane().ghost.accepted === "", "left after deleting");
    }
    return "4 kinds";
  });
  await check("none in a running program or a password prompt", async () => {
    type("cat\r");
    await sleep(300);
    type("echo Өг");
    await noSuggestion("in cat");
    type("\x15\x04");
    await until("prompt", () => marks().atPrompt);
    type("read -s secret\r");
    await sleep(300);
    type("echo Өг");
    await noSuggestion("in read -s");
    type("\r");
    await until("prompt", () => marks().atPrompt);
    type("\x12");
    await sleep(200);
    type("echo Өг");
    await noSuggestion("in history search");
    type("\x07");
    await sleep(200);
    await dropLine();
    type("echo 'a\r");
    await sleep(200);
    type("echo Өг");
    await noSuggestion("in a second line");
    type("\x03");
    await sleep(200);
  });
  await check("insert doesn't run", async () => {
    const before = count();
    pane().insert("echo inserted\n");
    await sleep(500);
    must(count() === before, "it ran");
    const c = await marked("");
    must(marks().output(c) === "inserted", marks().output(c));
    if (!pane().term.modes.bracketedPasteMode) return "one line (several lines are only copied, not tried)";
    pane().insert("echo one\necho two");
    await sleep(500);
    must(count() === before + 1, "several lines ran");
    type("\x03");
    await until("prompt", () => marks().atPrompt);
    return "one line and two lines";
  });
  await check("project starts with one click", async () => {
    const p = { id: "t", name: "t", dir: pane().cwd, cmd: "sleep 305", tabs: [], active: 0 };
    launch(p);
    await until("sleep", () => !marks().atPrompt && marks().list.at(-1)?.text === "sleep 305");
    launch(p);
    must(p.tabs.length === 1, "started twice");
    type("\x03");
    await until("prompt", () => marks().atPrompt);
    return `${last().text}, code ${last().code}`;
  });
  await check("a missing program's installer waits", async () => {
    newTab();
    pane().launch("ami-no-such-program", "echo INSTALLER");
    await until("the installer", () => /echo INSTALLER$/.test(screen()));
    must(count() === 1, "it ran");
    type("\x03");
    await until("prompt", () => marks().atPrompt);
    pane().launch("false", "echo INSTALLER");
    await until("false", () => last().text === "false" && last().code === 1);
    await sleep(300);
    must(marks().atPrompt && !/echo INSTALLER$/.test(screen()), "offered for a program that exists");
    await closePanes([pane()]);
    return "in the command line, not run";
  });
  await check("HUD numbers", async () => {
    document.hasFocus = () => true; // the test window doesn't take the keyboard
    const $ = (id: string) => document.getElementById(id)!.textContent!;
    if (!hud.isOpen) run("hud");
    run("hud");
    must(!hud.isOpen, "not hidden");
    await sleep(1200);
    const frozen = $("hud-clock");
    await sleep(1200);
    must($("hud-clock") === frozen, "the clock runs while hidden");
    run("hud");
    await until("numbers", () => /\d%/.test($("hud-cpu")) && /GB/.test($("hud-mem")) && /\/s/.test($("hud-rx")) && $("hud-git").includes("package.json") === false && $("hud-git") !== "", 15_000);
    return { cpu: $("hud-cpu"), memory: $("hud-mem"), down: $("hud-rx"), git: $("hud-git"), servers: document.querySelectorAll("#hud-servers .hud-item").length };
  });
}

const key = (at: Element, name: string, shiftKey = false) => at.dispatchEvent(new KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true }));
const fill = (field: HTMLInputElement | HTMLSelectElement, value: string, event: string) => {
  field.value = value;
  field.dispatchEvent(new Event(event, { bubbles: true }));
};

/** test/selftest.sh starts the app with a script whose name tries to run something. */
async function opened() {
  await check("a script waits in the command line of its folder", async () => {
    await until("the new tab", () => document.querySelectorAll(".tab").length === 2);
    await until("the command line", () => marks().atPrompt && /command'$/.test(screen()));
    await sleep(500);
    must(marks().list.length === 0 && !/^HACKED/m.test(screen()), `ran: ${screen()}`);
    must(pane().cwd.endsWith("/Нээх хавтас"), pane().cwd);
    const line = screen().split("\n").at(-1);
    const c = await marked("");
    must(c.code === 0 && marks().output(c) === "SCRIPT RAN", [c.code, marks().output(c)]);
    return line;
  });
  await check("paths", async () => {
    const cwd = pane().cwd;
    const texts = ["ө.md", "./ө.md:3:7", "nothing.md", "ө.md\n", "https://ami.mn"];
    const seen = await invoke<boolean[]>("paths_exist", { cwd, texts });
    must(seen.join() === "true,true,false,false,false", seen);
    const refused = [];
    for (const [command, args] of [["open_path", { cwd, text: "nothing.md" }], ["open_external", { url: "file:///etc/hosts" }], ["open_external", { url: "mailto:a@b.mn" }]] as const)
      refused.push(await invoke(command, args).then(() => "opened", String));
    return must(!refused.includes("opened"), refused);
  });
  await check("search", async () => {
    type("clear; printf 'нэг Нэг\\nНЭГ\\n'\r");
    await until("the text", () => marks().atPrompt && /^нэг Нэг\nНЭГ$/m.test(screen()));
    run("search");
    const bar = document.querySelector(".search")!;
    const field = bar.querySelector("input")!;
    const count = () => bar.querySelector("span")!.textContent;
    must(document.activeElement === field, "not focused");
    fill(field, "нэг", "input");
    await until("matches", () => /^\d+ \/ 3$/.test(count()!) );
    const seen = [count()];
    key(field, "Enter");
    seen.push(count());
    key(field, "Enter", true);
    seen.push(count());
    must(seen[0] === seen[2] && seen[0] !== seen[1], seen);
    bar.querySelector<HTMLElement>("[aria-pressed]")!.click();
    await until("one match", () => count() === "1 / 1");
    key(field, "Escape");
    must(!document.querySelector(".search") && document.activeElement === pane().term.textarea, "focus did not come back");
    return seen;
  });
  await check("palette", async () => {
    run("palette");
    const field = document.querySelector<HTMLInputElement>(".palette input")!;
    must(document.activeElement === field, "not focused");
    fill(field, t("do_splitRight"), "input");
    key(field, "Enter");
    await until("two panes", () => panes().length === 2);
    await until("focus", () => document.activeElement === pane().term.textarea);
    run("palette");
    document.querySelector<HTMLDialogElement>(".palette")!.close();
    await until("focus after closing", () => document.activeElement === pane().term.textarea);
    return "ran, focus came back";
  });
  await check("settings reach every pane", async () => {
    run("settings");
    fill(document.querySelector<HTMLSelectElement>("#st-theme")!, THEMES[2], "change");
    fill(document.querySelector<HTMLInputElement>("#st-font")!, "Menlo", "change");
    fill(document.querySelector<HTMLInputElement>("#st-size")!, "16", "input");
    document.querySelector<HTMLDialogElement>("#settings")!.close();
    const seen = panes().map(({ term: { options: o } }) => [o.fontSize, o.fontFamily!.split(",")[0], o.theme!.background].join(" "));
    return must(seen.length === 2 && seen.every((s) => s === '16 "Menlo" #120c16'), seen);
  });
}

async function strange() {
  await check("a name with a line break is left out", async () => {
    await until("the new tab", () => document.querySelectorAll(".tab").length === 2);
    await until("the notice", () => document.querySelector(".notice")?.textContent === t("strangeName"));
    await until("prompt", () => marks().atPrompt);
    await sleep(500);
    must(marks().list.length === 0 && /ӨМНӨХ>$/.test(screen()), screen());
    return screen();
  });
}

/** One real answer about a failed command. */
async function realAnswer() {
  await check("Explain", async () => {
    await until("prompt", () => marks().atPrompt);
    await marked("git init -q --bare far.git; git clone -q far.git a 2>/dev/null; git clone -q far.git b 2>/dev/null; git config --global user.name a; git config --global user.email a@b");
    await marked("for d in a b; do (cd $d; git checkout -q -b main; git commit -q --allow-empty -m $d); done; (cd a; git push -q origin main); cd b");
    const c = await marked("git push origin main");
    must(c.code === 1, c.code);
    const before = marks().list.length;
    ultron.explain(c.text, marks().output(c));
    const log = document.getElementById("ul-log")!;
    await until("the answer", () => document.getElementById("ul-status")!.className === "ready" && document.getElementById("ul-send")!.textContent === t("ulAsk") && log.querySelector(".ul-answer")!.textContent, 170_000);
    await sleep(8000); // time to look at the connections from outside
    must(marks().list.length === before && marks().atPrompt, "something ran");
    return { answer: log.querySelector(".ul-answer")!.textContent, warnings: log.querySelectorAll(".ul-warn").length, commands: [...log.querySelectorAll(".ul-code pre")].map((e) => e.textContent) };
  });
}

/** Nothing to do for 40 seconds: the CPU use is measured from outside. */
async function idle(mode: string) {
  await until("prompt", () => marks().atPrompt);
  document.hasFocus = () => mode === "idle-focused";
  if (mode === "idle-hidden") run("hud");
  window.dispatchEvent(new Event("blur"));
  const end = Date.now() + 40_000;
  await new Promise<void>((done) => {
    const timer = setInterval(() => Date.now() > end && (clearInterval(timer), done()), 1000);
  });
  report.idle = { ok: true, seen: { page: document.visibilityState, hud: hud.isOpen } };
}

export async function selfTest(mode: string) {
  report.home = { ok: expandHome("~").length > 1, seen: document.visibilityState };
  if (mode === "restore") await restore();
  else if (mode === "zsh" || mode === "bash") await shell();
  else if (mode === "open") await opened();
  else if (mode === "strange") await strange();
  else if (mode === "ultron") await realAnswer();
  else if (mode.startsWith("idle")) await idle(mode);
  else await core();
  // The second run ends through the real Quit button.
  await invoke("self_test_done", { report, exit: mode !== "restore" });
  dialogButton(true)?.click();
}
