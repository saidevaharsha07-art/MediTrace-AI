import { spawn } from "bun";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execSync } from "node:child_process";

const ROOT = resolve(import.meta.dir, "..");
const PORT = 3193;
const TMP = mkdtempSync(join(tmpdir(), "meditrace-secret-"));
const DB_PATH = join(TMP, "meditrace.db");
const SENTINEL = "SYNTHETIC_GEMINI_SECRET_84271";

let pass = 0, fail = 0, failures = [];
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ok  " + name); }
  else { fail++; failures.push(name + (extra ? ` :: ${extra}` : "")); console.log("  FAIL " + name + (extra ? ` :: ${extra}` : "")); }
}

// 1. .env not tracked
const tracked = execSync("git ls-files", { cwd: ROOT }).toString();
check(".env not tracked", !tracked.split(/\n/).includes(".env"));
check(".env.* not tracked except example", !tracked.split(/\n/).some((f) => /^\.env\./.test(f) && f !== ".env.example"));

// 2. .env.example placeholders only for secrets
const fs = await import("node:fs");
const example = fs.readFileSync(join(ROOT, ".env.example"), "utf8");
const secretLines = example.split(/\n/).filter((l) => /GEMINI_API_KEY|ADMIN_PASSWORD|DOCUMENT_ENCRYPTION_KEY/i.test(l) && !l.trim().startsWith("#"));
let allEmpty = true;
for (const l of secretLines) {
  const v = l.split("=").slice(1).join("=").trim();
  if (v !== "") allEmpty = false;
}
check(".env.example secrets are empty placeholders", allEmpty);

// 3. frontend bundle does not contain sentinel
const { mkdirSync } = await import("node:fs");
mkdirSync("/tmp/scratchpad/secretbundle", { recursive: true });
try { Bun.spawnSync([process.execPath, "build", "public/app.js", "--outdir", "/tmp/scratchpad/secretbundle"], { cwd: ROOT }); } catch {}
const bundleText = execSync("grep -rl 'SYNTHETIC_GEMINI_SECRET_84271' /tmp/scratchpad/secretbundle 2>/dev/null || true").toString();
check("sentinel not in frontend bundle", bundleText.trim() === "");

// 4. production startup rejects missing encryption key
const baseEnv = {
  NODE_ENV: "production",
  PORT: String(PORT),
  HOST: "127.0.0.1",
  DATABASE_PATH: DB_PATH,
  ADMIN_EMAIL: "admin@test.example",
  ADMIN_PASSWORD: "StrongPassword123!",
  SEED_DEMO: "0",
  MEDITRACE_DISABLE_DOTENV: "1",
  GEMINI_API_KEY: SENTINEL,
};
// remove encryption key
delete baseEnv.DOCUMENT_ENCRYPTION_KEY;
const proc = spawn([process.execPath, "server.js"], { cwd: ROOT, env: { ...process.env, ...baseEnv }, stdout: "pipe", stderr: "pipe" });
let log = "";
(async () => { for await (const c of proc.stdout) log += new TextDecoder().decode(c); })();
(async () => { for await (const c of proc.stderr) log += new TextDecoder().decode(c); })();
// wait a bit
await Promise.race([proc.exited, Bun.sleep(3000)]);
try { proc.kill(); } catch {}
await Bun.sleep(200);
// check if process exited (it should have thrown)
check("production rejects missing encryption key", log.includes("Startup blocked"));
check("sentinel not in startup logs", !log.includes(SENTINEL));
check("startup error does not print key value", !log.includes("a1".repeat(32)));

console.log("");
console.log(`RESULT: ${pass} passed, ${fail} failed`);
if (failures.length) { console.log("FAILURES:"); failures.forEach((f) => console.log(" - " + f)); }
process.exit(fail ? 1 : 0);