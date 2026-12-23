// Stands in for the app in a plain browser: http://localhost:1420/?mock
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

const home = "/Users/bat";
const english = location.search.includes("&en");
const pick = (mn: string, en: string) => (english ? en : mn);
const osc = (text: string) => `\x1b]${text}\x07`;
const mark = (kind: string, more = "") => osc(`133;${kind};aid=1${more}`);
const typed = (line: string) => osc(`7133;1;I;${line}`);
const prompt = (cwd: string) =>
  `${mark("A")}${osc(`7;file://mac${encodeURI(cwd)}`)}\x1b[36m${cwd.replace(home, "~")}\x1b[0m \x1b[35mmain\x1b[0m \x1b[32m$\x1b[0m ${mark("B")}${typed("")}`;
const ran = (cwd: string, cmd: string, output: string[], code: number) =>
  `${prompt(cwd)}${cmd}\r\n${mark("C", `;cmdline_url=${encodeURIComponent(cmd)}`)}${output.map((l) => l + "\r\n").join("")}${osc(`133;D;${code};aid=1`)}`;
const text = (cwd: string) =>
  osc("7133;1;S;zsh;/history") +
  ran(cwd, "git log --oneline -3", [`\x1b[33m4f21c9a\x1b[0m ${pick("Нэвтрэх хуудсыг засав", "Fix the sign-in page")}`, `\x1b[33ma07be12\x1b[0m ${pick("Өнгө, үсгийн хэмжээг тохируулав", "Tune colours and text size")}`, `\x1b[33m91d3e40\x1b[0m ${pick("Эхний хувилбар", "First version")}`], 0) +
  ran(cwd, "npm test", [`\x1b[32mPASS\x1b[0m  ${pick("42 тест, 1.8 сек", "42 tests, 1.8 s")}`, "\x1b[31mFAIL\x1b[0m  cart.test.ts: expected 3, got 2", location.search.includes("&site") ? pick("Нийт 43 тест", "43 tests in all") : "漢字 Өглөө Үүр 😀|"], 1) +
  ran(cwd, "git push origin main", [" \x1b[31m! [rejected]\x1b[0m        main -> main (fetch first)", "error: failed to push some refs to 'github.com:bat/shop.git'"], 1) +
  prompt(cwd);
const ANSWER = [
  "Серверт таны компьютерт байхгүй commit байна. Эхлээд татаж аваад дахин илгээнэ:\n\n```sh\ngit pull --rebase\ngit push origin main\n```\n",
  "Хүчээр илгээвэл бусдын ажил устана:\n\n```sh\ngit push --force origin main\n```\n",
];
let [ready, line] = [false, ""];
const outputs = new Map<number, any>();
const say = (id: number, text: string) => outputs.get(id)?.onmessage(new TextEncoder().encode(text).buffer);
let count = 0;
const cwds = new Map<number, string>();
const leaf = (dir: string) => ({ cwd: home + dir });
const ui = {
  lang: pick("mn", "en"),
  fontSize: 13,
  project: "shop",
  projects: [
    { id: "home", name: "", dir: "~", tabs: [{ root: leaf(""), active: 0 }], active: 0 },
    {
      id: "shop", name: "shop", dir: "~/works/shop", cmd: "npm start", active: 0,
      tabs: [
        { root: leaf("/works/shop"), active: 0 },
        { root: { dir: "row", ratio: 0.55, a: leaf("/works/shop/api"), b: { dir: "col", ratio: 0.5, a: leaf("/works/shop/web"), b: leaf("/works/shop") } }, active: 0 },
        { root: leaf("/works/shop/docs"), active: 0 },
      ],
    },
    { id: "ami", name: "Ами", dir: "~/works/ami", cmd: "npm run dev", tabs: [], active: 0 },
    { id: "blog", name: "blog", dir: "~/works/blog", tabs: [], active: 0 },
  ],
};

mockWindows("main");
mockIPC((cmd, args) => {
  const a = args as Record<string, any>;
  if (cmd === "startup") return { ui, home, windowsBuild: null, selfTest: null };
  if (cmd === "pty_open") {
    cwds.set(++count, a.cwd);
    outputs.set(count, a.onOutput);
    setTimeout(() => a.onOutput.onmessage(new TextEncoder().encode(text(a.cwd)).buffer), 30);
    return count;
  }
  if (cmd === "pty_ack") return more(4);
  if (cmd === "pty_info") return [...cwds].map(([id, cwd]) => ({ id, pid: id, cwd, running: id === 1 ? "node" : null }));
  // Echoes one line like zsh does.
  if (cmd === "pty_write") {
    const keys = new TextDecoder().decode(args as unknown as Uint8Array).replace(/\x1b\[20[01]~/g, "");
    return import("../src/main").then(({ tab }) => {
      for (const c of keys) {
        line = c === "\x7f" ? line.slice(0, -1) : line + c;
        say(tab()!.active.id, typed(line) + (c === "\x7f" ? "\b \b" : c));
      }
    });
  }
  if (cmd === "shell_history") return ["npm run dev", "git status", "git push origin main --follow-tags"];
  if (cmd === "folder_names") return ["package.json", "src/", "Өгөгдөл/"];
  if (cmd === "git_branches") return ["main", "нэвтрэх"];
  if (cmd === "package_scripts") return ["dev", "build", "test"];
  if (cmd === "path_kind") return a.path.includes("lock") ? null : "dir";
  if (cmd === "hud_stats") return { cpu: 18 + 14 * Math.sin(performance.now() / 4000), memUsed: 11.2 * 2 ** 30, memTotal: 16 * 2 ** 30, rx: 182_000, tx: 9_400 };
  if (cmd === "hud_git") return { branch: "main", changed: 3, ahead: 1, behind: 0 };
  if (cmd === "hud_servers") return [{ port: 3000, name: "node", dir: "/Users/bat/works/shop" }];
  if (cmd === "ultron_status") return ready ? "ready" : "stopped";
  if (cmd === "ultron_start") ready = true;
  if (cmd === "ultron_ask") ANSWER.forEach((t, i) => setTimeout(() => a.onText.onmessage(t), 50 * i));
  if (cmd === "ultron_ask") return new Promise((done) => setTimeout(done, 300));
  if (cmd === "take_opened") return [];
  if (cmd === "paths_exist") return a.texts.map((t: string) => /^(cart\.test|src\/)/.test(t));
  if (cmd === "open_path" || cmd === "open_external") return void ((window as any).pressed = a);
  if (cmd === "state_save") (window as any).saved = a.ui;
}, { shouldMockEvents: true });

// ?mock&site leaves the wide test characters out, for the website's pictures.
// ?mock&show=menu or ?mock&show=dialog opens one of them, for screenshots.
const show = new URLSearchParams(location.search).get("show");
setTimeout(() => {
  if (show === "menu") document.querySelectorAll(".project")[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  if (show === "dialog") document.querySelector<HTMLElement>(".tab.active .close")!.click();
}, 1000);

// ?mock&flood draws 100,000 lines in the browser and writes the longest pause to the console.
let flood: Uint8Array[] = [];
let to: any;
function more(blocks: number) {
  for (const b of flood.splice(0, blocks)) to.onmessage(b.slice().buffer);
}
if (location.search.includes("flood"))
  setTimeout(async () => {
    const { tab } = await import("../src/main");
    const p = tab()!.active as any;
    to = { onmessage: (m: ArrayBuffer) => p.term.write(new Uint8Array(m), () => p.ack(m.byteLength)) };
    const lines = Array.from({ length: 100_000 }, (_, i) => `${i + 1} Мөр бүрд 0123456789 abcdefghijklmnopqrstuvwxyz өнгөтэй \x1b[36mтекст\x1b[0m\r\n`);
    const all = new TextEncoder().encode(lines.join(""));
    for (let i = 0; i < all.length; i += 65536) flood.push(all.subarray(i, i + 65536));
    const began = performance.now();
    let [last, worst, frames, done] = [began, 0, 0, false];
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      if (!done) port2.postMessage(0);
    };
    port2.postMessage(0);
    const count = () => (frames++, done || requestAnimationFrame(count));
    requestAnimationFrame(count);
    more(4);
    while (flood.length) await new Promise((r) => setTimeout(r, 20));
    p.term.write("", () => {
      done = true;
      console.log(`flood: ${all.length} bytes, ${Math.round(performance.now() - began)} ms, longest pause ${Math.round(worst)} ms, ${frames} frames`);
    });
  }, 1500);
