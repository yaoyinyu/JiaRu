import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function secretLocations(text) {
  const hits = [];
  const patterns = [
    ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g],
    ["api-token", /\b(?:sk-[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16})\b/g],
    ["credential-assignment", /\b(?:AGNES_API_KEY|VOLCENGINE_ARK_API_KEY|SMS_ACCESS_KEY_SECRET|WECHAT_APP_SECRET)\s*[=:]\s*["'`]?([A-Za-z0-9_+/=.-]{24,})/g],
  ];
  for (const [type, pattern] of patterns) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1] ?? match[0];
      if (/^(?:test|mock|dummy|fake|example|your[-_]|e2e[-_]|sk-test|sk-mock|sk-fake)/i.test(value)) continue;
      hits.push({ line: text.slice(0, match.index).split("\n").length, type });
    }
  }
  return hits;
}

export function checkRepositorySecrets({ cwd = process.cwd(), staged = false } = {}) {
  const root = realpathSync(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  const args = staged ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]
    : ["ls-files", "--cached", "--others", "--exclude-standard", "-z"];
  const files = [...new Set(execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\0").filter(Boolean))];
  const findings = [];
  let checked = 0;
  let skipped = 0;
  for (const file of files) {
    if (!/\.(?:[cm]?[jt]sx?|py|md|json|ya?ml|toml|ini|conf|inc|env|example|sh|ps1|pem|key)$/i.test(file) && !path.basename(file).startsWith(".env")) { skipped++; continue; }
    let bytes;
    if (staged) bytes = execFileSync("git", ["show", "--no-textconv", `:${file}`], { cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    else {
      let resolved;
      try { resolved = realpathSync(path.join(root, file)); } catch { skipped++; continue; }
      if (!resolved.startsWith(root + path.sep) || statSync(resolved).size > 8 * 1024 * 1024) { skipped++; continue; }
      bytes = readFileSync(resolved);
    }
    if (bytes.includes(0)) { skipped++; continue; }
    checked++;
    for (const hit of secretLocations(bytes.toString("utf8"))) findings.push({ file, ...hit });
  }
  return { ok: findings.length === 0, mode: staged ? "staged" : "worktree", checked, skipped, findings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = checkRepositorySecrets({ staged: process.argv.includes("--staged") });
    // 只输出位置和类型，任何命中值均不进入日志。
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
  } catch { console.error("敏感信息检查失败，请检查 Git 和文件读取权限"); process.exitCode = 2; }
}
