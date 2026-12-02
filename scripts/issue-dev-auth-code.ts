import { issueOfflineDevCode } from "../src/lib/auth/offline-dev-code.ts";

// 仅用于本机隔离开发库，输出到调用者终端；不经过 HTTP 或服务日志。
const args = process.argv.slice(2);
if (args.length !== 4 || args[0] !== "--phone" || args[2] !== "--db") {
  process.stderr.write("用法：node --experimental-strip-types scripts/issue-dev-auth-code.ts --phone 13800138000 --db .local-dev/auth/user.db\n");
  process.exitCode = 1;
} else {
  try {
    const result = issueOfflineDevCode(args[1], args[3]);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : "离线发码失败"}\n`);
    process.exitCode = 1;
  }
}
