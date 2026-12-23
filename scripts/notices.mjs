// Writes licenses/THIRD-PARTY.txt: every library inside the app with its licence text.
// Run after changing dependencies: npm run notices
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const found = new Map(); // name and version: { license, texts }

function add(name, version, license, dir) {
  const files = readdirSync(dir).filter((f) => /^(licen[sc]e|copying|notice|unlicense)/i.test(f) && !f.endsWith(".rs"));
  const texts = files.flatMap((f) => {
    try {
      return [readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trim()];
    } catch {
      return []; // a folder
    }
  });
  found.set(`${name} ${version}`, { license: license ?? "see the text", texts });
}

for (const name of Object.keys(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies)) {
  const dir = join(root, "node_modules", name);
  const { version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  add(name, version, license, dir);
}

for (const target of ["aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc"]) {
  const args = ["metadata", "--format-version=1", "--locked", "--filter-platform", target, "--manifest-path", join(root, "src-tauri/Cargo.toml")];
  const { packages, resolve } = JSON.parse(execFileSync("cargo", args, { maxBuffer: 1 << 28 }));
  const nodes = new Map(resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    // Build tools and test libraries are not in the app.
    for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg);
  };
  visit(resolve.root);
  for (const p of packages) if (seen.has(p.id) && p.id !== resolve.root) add(p.name, p.version, p.license, dirname(p.manifest_path));
}

const byText = new Map();
const lines = [];
for (const [name, { license, texts }] of [...found].sort(([a], [b]) => (a < b ? -1 : 1))) {
  lines.push(`${name}: ${license}${texts.length ? "" : " (no licence file in the package)"}`);
  for (const text of texts) byText.set(text, [...(byText.get(text) ?? []), name]);
}
const rule = "=".repeat(78);
const parts = [...byText].map(([text, names]) => `${rule}\n${names.join(", ")}\n${rule}\n\n${text}\n`);
writeFileSync(join(root, "licenses/THIRD-PARTY.txt"), `Libraries inside Ami Terminal and their licences. Their source is at https://crates.io/crates/<name>, and for\nnames that begin with @ at https://www.npmjs.com/package/<name>. None of them was changed.\nThe orb comes from OpenUltron, see OpenUltron-LICENSE.txt and OpenUltron-NOTICE.txt.\n\n${lines.join("\n")}\n\n${parts.join("\n")}`);
console.log(`${found.size} libraries, ${byText.size} licence texts`);
if (!existsSync(join(root, "licenses/OpenUltron-LICENSE.txt"))) throw new Error("the OpenUltron licence is missing");
