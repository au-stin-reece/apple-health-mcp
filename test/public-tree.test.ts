// script/check-public-tree.mjs must fail on personal details and secrets in the
// committed files, and pass on this repo as it is.
//
// Every planted value below is fake and assembled at runtime, so this file
// itself passes the checker (and gitleaks) when it runs over the real repo.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "script/check-public-tree.mjs");
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const j = (...parts: string[]) => parts.join("");
const FAKE = {
  login: j("austin", "reece"),
  email: j("someone", "@", "gmail.com"),
  teamId: j("Q1W2E", "3R4T5"),
  host: j("health-bridge-q7x2", ".vercel", ".app"),
  pgUrl: j("postgres", "://neondb_owner:", "npg_Zq8XvK2mLw9T", "@ep-fake-1234.us-east-2.aws.neon.tech/neondb"),
  vercelToken: j("vcp", "_", "4fK9qLm2Xz8RtY6wPb3NcVd7"),
  hexToken: j("9f8e7d6c5b4a", "39281706f5e4d3c2b1a0"),
};

const run = (repo: string) => spawnSync(process.execPath, [script, repo], { encoding: "utf8" });

// A small repo shaped like this one: clean unless `files` adds something.
function repo(files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "public-tree-"));
  dirs.push(dir);
  const all: Record<string, string> = {
    ".gitignore": "node_modules/\n.env\nios/Signing.xcconfig\n",
    ".env.example": "DATABASE_URL=\nINGEST_TOKEN=\nMCP_TOKEN=\n",
    "package.json": '{ "repository": "git+https://github.com/au-stin-reece/apple-health-mcp.git" }\n',
    "ios/Signing.xcconfig.example": "DEVELOPMENT_TEAM =\nPRODUCT_BUNDLE_IDENTIFIER = com.example.healthbridge\n",
    "README.md": "Paste https://your-app.vercel.app/mcp. Team ID looks like `AB12CD34EF`.\n",
    ...files,
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);
  git("init", "-q");
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git("add", "-A", "-f");
  git("commit", "-q", "-m", "fixture");
  return { dir, git };
}

it("passes on this repo's committed files", () => {
  const result = run(root);
  expect(result.stdout + result.stderr).toContain("clean");
  expect(result.status).toBe(0);
});

it("passes on a clean repo with example placeholders", () => {
  expect(run(repo().dir).status).toBe(0);
});

it("allows sleep code, which is a feature again", () => {
  const { dir } = repo({ "src/a.ts": `registerTool("get_${j("sleep", "_nights")}");\n` });
  expect(run(dir).status).toBe(0);
});

describe("fails on a planted violation", () => {
  const cases: [string, Record<string, string>][] = [
    ["login", { "src/a.ts": `// see /Users/${FAKE.login}/notes\n` }],
    ["login", { "ios/project.yml": `${j("bundle", "IdPrefix")}: com.${FAKE.login}\n` }],
    ["email", { "README.md": `Questions: ${FAKE.email}\n` }],
    ["team-id", { "ios/project.yml": `settings:\n  ${j("DEVELOPMENT_", "TEAM")}: ${FAKE.teamId}\n` }],
    ["team-id", { "ios/Other.xcconfig": `${j("DEVELOPMENT_", "TEAM")} = ${FAKE.teamId}\n` }],
    ["bundle-id", { "ios/Other.xcconfig": `${j("PRODUCT_BUNDLE_", "IDENTIFIER")} = com.realperson.healthbridge\n` }],
    ["vercel-host", { "src/a.ts": `const url = "https://${FAKE.host}/mcp";\n` }],
    ["postgres-url", { "docs/setup.md": `Use ${FAKE.pgUrl}\n` }],
    ["vercel-token", { "src/a.ts": `const t = "${FAKE.vercelToken}";\n` }],
    ["env-secret", { ".env.example": `MCP_TOKEN=${FAKE.hexToken}\n` }],
    ["env-file", { ".env": "PORT=3000\n" }],
    ["signing-file", { "ios/Signing.xcconfig": "DEVELOPMENT_TEAM =\n" }],
    ["signing-not-ignored", { ".gitignore": "node_modules/\n" }],
    ["handoff", { "NOTES.md": `${j("HAND", "OFF")}: finish the iOS sync\n` }],
    ["handoff", { [j("Hand", "off.md")]: "notes\n" }],
    ["agent-notes", { ".claude/notes.md": "notes\n" }],
  ];

  it.each(cases)("%s", (rule, files) => {
    const result = run(repo(files).dir);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`  ${rule}  `);
  });
});

it("never prints the text it caught", () => {
  const result = run(repo({ "a.md": `${FAKE.email} ${FAKE.host} ${FAKE.teamId}\n` }).dir);
  expect(result.status).toBe(1);
  for (const value of [FAKE.email, FAKE.host, FAKE.teamId]) expect(result.stdout + result.stderr).not.toContain(value);
});

it("only reads the committed files, not uncommitted ones or history", () => {
  const { dir, git } = repo({ "src/a.ts": `// ${FAKE.email}\n` });
  writeFileSync(join(dir, "src/a.ts"), "// fixed in the working folder only\n");
  expect(run(dir).status).toBe(1); // the commit still has it

  git("commit", "-q", "-am", "remove it");
  expect(run(dir).status).toBe(0); // history still has it; the tree doesn't

  writeFileSync(join(dir, "scratch.md"), `${FAKE.email}\n`);
  expect(run(dir).status).toBe(0); // never committed
});
