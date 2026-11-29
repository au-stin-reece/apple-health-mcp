#!/usr/bin/env node
// Fails if the files in a commit contain secrets or personal details that must
// never be in this public repo. It reads the committed tree (HEAD by default),
// not the working folder and not git history.
//
//   node script/check-public-tree.mjs [repo-dir] [commit]
//
// Findings print as `path:line  rule  why`. The matched text is never printed,
// so a failing CI log doesn't republish what it caught.
//
// No needle here is a personal value written out. Rules are structural
// ("DEVELOPMENT_TEAM must be empty or an example"), so they catch the real
// Team ID or app hostname without this file having to contain them. The
// two literals (the old login, the old table name) are assembled at runtime so this file passes itself.

import { execFileSync } from "node:child_process";
import { posix } from "node:path";

const LOGIN = ["austin", "reece"].join("");
const OLD_TABLE = new RegExp(["sleep", "nights"].join("_"), "i");

// Path rules: files that must not be committed at all.
const AGENT_DIRS = new Set([".claude", ".cursor", ".codex", ".windsurf", ".aider", ".t3"]);
const pathRules = [
  { rule: "agent-notes", why: "agent notes folder", test: (p) => p.split("/").some((s) => AGENT_DIRS.has(s)) },
  { rule: "handoff", why: "handoff notes file", test: (p) => /handoff/i.test(p) },
  { rule: "sleep-nights", why: "removed sleep feature leftover", test: (p) => OLD_TABLE.test(p) },
  { rule: "env-file", why: "real .env file (only .env.example may be committed)", test: (p) => /^\.env(?!\.example$)/.test(posix.basename(p)) },
  { rule: "signing-file", why: "Signing.xcconfig is personal and must stay gitignored", test: (p) => posix.basename(p) === "Signing.xcconfig" },
  { rule: "vercel-dir", why: ".vercel/ holds project and team IDs", test: (p) => p.split("/").includes(".vercel") },
];

// Values that are obviously examples, not real.
const isPlaceholder = (v) => v === "" || /^[<$]|your|example|changeme|placeholder|^x+$|^\*+$|^\.\.\.$/i.test(v);
const TEAM_ID_EXAMPLES = new Set(["AB12CD34EF", "ABCDE12345", "XXXXXXXXXX", "0000000000"]);
const allowedEmail = (e) => /@(example\.(com|org|net)|users\.noreply\.github\.com)$/i.test(e);

function entropy(s) {
  const counts = {};
  for (const c of s) counts[c] = (counts[c] ?? 0) + 1;
  return Object.values(counts).reduce((h, n) => h - (n / s.length) * Math.log2(n / s.length), 0);
}

// Line rules: each returns true when the line is a violation.
const lineRules = [
  { rule: "login", why: "personal login (the repo owner au-stin-reece is fine)", test: (l) => l.toLowerCase().includes(LOGIN) },
  {
    rule: "email",
    why: "email address (only example.com or GitHub noreply addresses)",
    test: (l) => (l.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) ?? []).some((e) => !allowedEmail(e)),
  },
  { rule: "sleep-nights", why: "removed sleep feature leftover", test: (l) => OLD_TABLE.test(l) },
  { rule: "handoff", why: "handoff notes", test: (l) => /\bHANDOFF\b/.test(l) },
  {
    rule: "team-id",
    why: "real-looking Apple DEVELOPMENT_TEAM (leave it empty; it belongs in gitignored Signing.xcconfig)",
    test: (l) => {
      const m = l.match(/DEVELOPMENT_TEAM["']?\s*[:=]\s*["']?([A-Za-z0-9]+)/);
      return !!m && /^[A-Z0-9]{10}$/.test(m[1]) && !TEAM_ID_EXAMPLES.has(m[1]) && !/^YOUR/i.test(m[1]);
    },
  },
  {
    rule: "bundle-id",
    why: "bundle ID that isn't com.example.* (the real one belongs in gitignored Signing.xcconfig)",
    test: (l) => {
      const m = l.match(/(?:PRODUCT_BUNDLE_IDENTIFIER|bundleIdPrefix)["']?\s*[:=]\s*["']?([^\s"';]+)/);
      return !!m && !/^(com\.example(\.|$)|\$)/.test(m[1]);
    },
  },
  {
    rule: "vercel-host",
    why: "real *.vercel.app hostname (use a placeholder like your-app.vercel.app)",
    test: (l) => (l.match(/[A-Za-z0-9<>{}_-]+(?=\.vercel\.app\b)/g) ?? []).some((label) => !/your|example|[<{]/i.test(label)),
  },
  {
    rule: "postgres-url",
    why: "Postgres/Neon connection string with a password",
    test: (l) =>
      [...l.matchAll(/postgres(?:ql)?:\/\/[^:\s/@]+:([^@\s]+)@([^\s/'"`]+)/g)].some(
        ([, pass, host]) => !isPlaceholder(pass) && !/^(password|pass|secret)$/i.test(pass) && !/localhost|127\.0\.0\.1|example|[<$]/.test(host),
      ),
  },
  { rule: "vercel-token", why: "Vercel token", test: (l) => /\bvc[pikar]_[A-Za-z0-9]{20,}/.test(l) },
  {
    rule: "env-secret",
    why: "live-looking secret in a KEY=value line",
    test: (l) => {
      const m = l.match(/^\s*(?:export\s+)?[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|_KEY|DATABASE_URL|POSTGRES_URL[A-Z_]*)=(.*)$/);
      if (!m) return false;
      const value = m[1].trim().replace(/^["']|["']$/g, "");
      return !isPlaceholder(value) && value.length >= 16 && entropy(value) >= 3;
    },
  },
];

function checkTree(repo = ".", commit = "HEAD") {
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { maxBuffer: 64 << 20 });
  const findings = [];
  const entries = git("ls-tree", "-r", "-z", "--full-tree", commit).toString().split("\0").filter(Boolean);

  for (const entry of entries) {
    const [meta, path] = entry.split("\t");
    const [, type, sha] = meta.split(" ");
    for (const r of pathRules) if (r.test(path)) findings.push({ path, line: 0, rule: r.rule, why: r.why });
    if (type !== "blob") continue;
    const content = git("cat-file", "blob", sha);
    if (content.includes(0)) continue; // binary (images)
    content.toString().split("\n").forEach((text, i) => {
      for (const r of lineRules) if (r.test(text)) findings.push({ path, line: i + 1, rule: r.rule, why: r.why });
    });
  }

  // Signing.xcconfig must stay gitignored, so a stray `git add .` can't publish it.
  try {
    git("check-ignore", "-q", "--no-index", "ios/Signing.xcconfig");
  } catch {
    findings.push({ path: ".gitignore", line: 0, rule: "signing-not-ignored", why: "ios/Signing.xcconfig must be gitignored" });
  }
  return findings;
}

{
  const [repo = ".", commit = "HEAD"] = process.argv.slice(2);
  const findings = checkTree(repo, commit);
  for (const f of findings) console.log(`${f.path}:${f.line}  ${f.rule}  ${f.why}`);
  if (findings.length) {
    console.error(`\n${findings.length} problem(s) in the committed files of ${commit}. Matched text is not shown on purpose.`);
    process.exit(1);
  }
  console.log(`check-public-tree: committed files of ${commit} are clean.`);
}
