// Eval: no env value appears in the repo working tree or in any commit, and
// (with --bundle) none appears in the built browser bundle.
// Usage: node scripts/secret-scan.mjs [--bundle]
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const PUBLIC_KEYS = new Set(["ALPACA_BASE_URL", "ALPACA_DATA_URL", "SUPABASE_URL"]);
const env = existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
const values = [];
for (const line of env.split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (!m || PUBLIC_KEYS.has(m[1])) continue;
  const v = m[2].trim();
  if (v.length >= 8) values.push([m[1], v]);
}
if (!values.length) { console.error("No secret values found to scan for (.env.local missing?)"); process.exit(2); }

let hits = 0;
const git = (args) => { try { return execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 }); } catch (e) { return e.status === 1 ? "" : (() => { throw e; })(); } };

const hasCommits = git(["rev-parse", "--verify", "-q", "HEAD"]).trim() !== "";
const revs = hasCommits ? git(["rev-list", "--all"]).split("\n").filter(Boolean) : [];
for (const [name, v] of values) {
  const tracked = git(["grep", "-lIF", "-e", v, "--cached"]).trim();
  if (tracked) { console.error(`LEAK ${name} in tracked files: ${tracked}`); hits++; }
  if (revs.length) {
    const hist = git(["grep", "-lIF", "-e", v, ...revs]).trim();
    if (hist) { console.error(`LEAK ${name} in history: ${hist.split("\n")[0]}`); hits++; }
  }
}

if (process.argv.includes("--bundle")) {
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const dir = join(".next", "static");
  if (!existsSync(dir)) { console.error("No .next/static; run npm run build first"); process.exit(2); }
  const files = walk(dir);
  for (const f of files) {
    const txt = readFileSync(f, "utf8");
    for (const [name, v] of values) if (txt.includes(v)) { console.error(`BUNDLE LEAK ${name} in ${f}`); hits++; }
  }
  console.log(`Scanned ${files.length} browser bundle files`);
}

console.log(`Scanned ${values.length} secret values, ${revs.length} commits: ${hits ? hits + " LEAKS" : "clean"}`);
process.exit(hits ? 1 : 0);
