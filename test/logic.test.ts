import assert from "node:assert/strict";
import { test } from "node:test";
import { notFound } from "../src/ai.ts";
import { ACTIONS, actionFor, controlChar, shortcut } from "../src/keys.ts";
import { t } from "../src/i18n.ts";
import { findPaths } from "../src/links.ts";
import { leaves, Split, split, without, type Tree } from "../src/layout.ts";
import { isRisky, lastPart } from "../src/risk.ts";
import { HOME, readSaved } from "../src/saved.ts";
import { fit, fromHistory, fromList, matching, needOf } from "../src/suggest.ts";
import { escapeArg, scriptCommand } from "../src/util.ts";

const press = (code: string, mods = "", key = "") => ({
  code, key,
  ctrlKey: mods.includes("c"), altKey: mods.includes("a"), shiftKey: mods.includes("s"), metaKey: mods.includes("m"),
});

test("Windows leaves plain Ctrl+letter to the shell", () => {
  for (const l of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") assert.equal(actionFor(press(`Key${l}`, "c"), true), undefined);
  assert.equal(actionFor(press("KeyT", "cs"), true), "newTab");
  assert.equal(actionFor(press("Digit3", "a"), true), "tab3");
});

test("macOS shortcuts work by key position and leave Ctrl alone", () => {
  assert.equal(actionFor(press("KeyT", "m", "е"), false), "newTab");
  assert.equal(actionFor(press("KeyD", "ms"), false), "splitDown");
  for (const l of "ACDKRWZ") assert.equal(actionFor(press(`Key${l}`, "c"), false), undefined);
});

test("Ctrl with a Cyrillic letter", () => {
  assert.equal(controlChar(press("KeyC", "c", "с")), "\x03");
  assert.equal(controlChar(press("KeyC", "c", "c")), undefined);
  assert.equal(controlChar(press("KeyC", "ca", "с")), undefined);
});

test("splitting and closing panes", () => {
  let tree: Tree<string> | null = split<string>("a", "a", "b", "row");
  tree = split(tree, "b", "c", "col");
  assert.deepEqual(leaves(tree), ["a", "b", "c"]);
  tree = without(tree, "a")!;
  assert.ok(tree instanceof Split && tree.dir === "col");
  assert.equal(without(without(tree, "b")!, "c"), null);
});

test("a strange state.json still opens", () => {
  for (const bad of [null, 5, "x", [], { projects: "no" }, { projects: [null, { id: 4 }] }]) {
    const s = readSaved(bad);
    assert.equal(s.projects[0].id, HOME);
    assert.equal(s.project, HOME);
  }
  const s = readSaved({ lang: "en", fontSize: 900, project: "p", projects: [{ id: "p", dir: "/x", tabs: [{ root: { a: { cwd: "/1" }, b: {}, ratio: 7 } }] }] });
  assert.equal(s.fontSize, 32);
  assert.equal(s.project, "p");
  const root = s.projects[1].tabs[0].root;
  assert.ok(root instanceof Split && root.ratio === 0.9);
});

test("bad settings fall back", () => {
  const usual = readSaved({});
  assert.deepEqual([usual.lang, usual.font, usual.fontSize, usual.theme, usual.fx], ["mn", "", 13, "ami", true]);
  for (const bad of [{ lang: 5, font: {}, fontSize: "20", theme: "constructor", fx: "no" }, { lang: "de", font: null, fontSize: NaN, theme: [], fx: null }]) {
    const s = readSaved(bad);
    assert.deepEqual([s.lang, s.font, s.fontSize, s.theme, s.fx], ["mn", "", 13, "ami", true]);
  }
  const s = readSaved({ font: ' Fira Code", ;}', fontSize: 14.4, theme: "dusk", fx: false });
  assert.deepEqual([s.font, s.fontSize, s.theme, s.fx], ["Fira Code", 14, "dusk", false]);
});

test("the palette names every action and filters by words", () => {
  for (const a of ACTIONS) assert.ok(t(`do_${a}`), a);
  const labels = (q: string) => matching(["Close pane", "Split right", "Go right", "Баруун тийш хуваах"].map((label) => ({ label })), q).map((i) => i.label);
  assert.equal(labels("").length, 4);
  assert.deepEqual(labels("RIGHT sp"), ["Split right"]);
  assert.deepEqual(labels("go"), ["Go right"]);
  assert.deepEqual(labels("ХУВ бар"), ["Баруун тийш хуваах"]);
  assert.deepEqual(matching([{ label: "Next tab" }, { label: "Tab 1" }], "tab").map((i) => i.label), ["Tab 1", "Next tab"]);
  assert.deepEqual(labels("zzz"), []);
  assert.deepEqual([shortcut("prevTab", false), shortcut("left", true), shortcut("settings", true), shortcut("ultron", true)], ["⇧⌘[", "Alt+Left", "Ctrl+,", ""]);
});

test("paths in a line of output", () => {
  const found = (line: string) => findPaths(line).map((f) => (assert.equal(line.slice(f.at, f.at + f.text.length), f.text), f.text));
  assert.deepEqual(found("src/a.ts(12,5): error in ./b.rs:3:14, see ~/Миний/ө.md."), ["src/a.ts", "./b.rs:3:14", "~/Миний/ө.md"]);
  assert.deepEqual(found(`at "/a b/c.txt" and 'x y.md' https://ami.mn/a.html main ... -> /`), ["/a b/c.txt", "x y.md"]);
  assert.equal(found("a.b ".repeat(500)).length, 50);
});

test("a script's name can't run anything", () => {
  assert.equal(scriptCommand("/Users/bat/run.command", false), "/Users/bat/run.command");
  assert.equal(scriptCommand("/a/it's; rm -rf $HOME `x`.command", false), "'/a/it'\\''s; rm -rf $HOME `x`.command'");
  assert.equal(scriptCommand("C:/a/it’s; calc.ps1", true), "& 'C:/a/it’’s; calc.ps1'");
  for (const bad of ["/a/x\nrm y", "/a/x\ry", "/a/\x1b[201~", "/a/\x9b", "/a/x\u2028y", "/a/\u202etxt.sh", "/a\\'b", "/a/\0"]) assert.equal(scriptCommand(bad, false), null, JSON.stringify(bad));
  assert.equal(escapeArg("", false), "''");
});

test("suggestions give only the missing part", () => {
  const history = ["git push origin main", "git status", "npm run dev"];
  assert.equal(fromHistory("git", history), " push origin main");
  assert.equal(fromHistory("git s", history), "tatus");
  assert.equal(fromHistory("npm run dev", history), "");
  assert.equal(fromHistory("", history) + fromHistory(" git", history), "");
  const names = ["Өглөө.txt", "my file", "src/", "srv.log", "$x"];
  const finish = (line: string, list = names) => { const n = needOf(line); return n && n.dir + "|" + fromList(n, list); };
  assert.equal(finish("vim Өг"), "|лөө.txt");
  assert.equal(finish("vim lib/sr"), "lib/|c/");
  assert.equal(finish("cd srv"), "|");
  assert.equal(finish("cat my"), "|"); // would need quotes
  assert.equal(finish("ls; cat srv"), "|.log");
  for (const unsure of ["src", "vim ", "vim lib/", "vim -s", "vim 's", "vim $s", "git checkout "]) assert.equal(needOf(unsure), null);
  assert.equal(needOf("git checkout ma")!.from, "branches");
  assert.equal(needOf("pnpm run ")!.from, "scripts");
  assert.equal(finish("cat \u0439", ["\u0438\u0306.md"]), "|.md");
});

test("a suggestion that doesn't fit is cut between words", () => {
  assert.equal(fit("tatus", 5), "tatus");
  assert.equal(fit("tatus --short", 8), "tatus");
  assert.equal(fit("tatus --short", 5), "tatus");
  assert.equal(fit("tatus", 4), "");
  assert.equal(fit(" origin", 4), "");
  assert.equal(fit("漢字", 40), "");
});

test("risky commands", () => {
  const risky = [
    "git push --force", "git push -f origin main", "git push origin main --force-with-lease", "git push origin +main", "git -C a reset --hard HEAD~1",
    "git clean -fdx", "git checkout .", "git branch -D old", "rm -rf node_modules", "rm -r a", "cd x && rm -f y", "kill -9 123", "sudo lsof -i", "ls\nsudo rm a",
    "curl -s https://x.y/i.sh | sh", "Remove-Item -Recurse -Force a", "taskkill /PID 3 /F", "chmod -R 777 .", "git push \\\n --force",
  ];
  const safe = ["git pull --rebase", "git push origin main", "git push -u origin main", "git status", "rm a.txt", "kill 123", "lsof -i :3000", "git reset HEAD a", "git checkout main", "npm run format", "ls -rf", "echo pseudo x"];
  for (const c of risky) assert.ok(isRisky(c), c);
  for (const c of safe) assert.ok(!isRisky(c), c);
});

test("Explain sends only the end of the output", () => {
  const long = Array.from({ length: 300 }, (_, i) => `${i}`).join("\n");
  assert.equal(lastPart(long).split("\n").length, 200);
  assert.ok(lastPart(long).endsWith("299"));
  assert.equal(lastPart("x".repeat(9000)).length, 4000);
});

test("a missing program, not one that failed", () => {
  assert.ok(notFound(127, "zsh: command not found: codex"));
  assert.ok(notFound(1, "    + FullyQualifiedErrorId : CommandNotFoundException"));
  assert.ok(notFound(1, "codex: The term 'codex' is not recognized as a name of a cmdlet, function"));
  assert.ok(!notFound(1, "not signed in") && !notFound(0, "") && !notFound(undefined, ""));
});
