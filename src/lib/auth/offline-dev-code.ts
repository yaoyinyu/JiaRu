import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { createUserDb } from "./db.ts";
import { CODE_DAILY_LIMIT, CODE_RESEND_INTERVAL_MS, CODE_TTL_MS, generateCode, hashCode, todayString } from "./sms.ts";
import { AuthError } from "./types.ts";

type DevEnvironment = Record<string, string | undefined>;

function unsafeDevDb(): never {
  throw new Error("离线发码仅允许显式启用的 .local-dev/auth/user.db 隔离开发库；Web 与命令须配置相同 JIARU_DB_PATH");
}

/** 校验固定开发路径及 SQLite 旁路文件，避免链接指向真实用户库。 */
export function assertIsolatedDevDb(dbPath: string, cwd: string, env: DevEnvironment): string {
  if (env.NODE_ENV === "production" || env.JIARU_DEV_SMS !== "1" || !env.JIARU_DB_PATH || !dbPath) {
    return unsafeDevDb();
  }
  const root = path.resolve(cwd);
  const expected = path.join(root, ".local-dev", "auth", "user.db");
  const selected = path.resolve(root, dbPath);
  if (path.relative(root, realpathSync(root)) !== "" || path.relative(expected, selected) !== "" ||
      path.relative(selected, path.resolve(root, env.JIARU_DB_PATH)) !== "") {
    return unsafeDevDb();
  }
  const paths = [path.join(root, ".local-dev"), path.dirname(selected), selected,
    `${selected}-wal`, `${selected}-shm`, `${selected}-journal`];
  for (const candidate of paths) {
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (stat.isSymbolicLink()) return unsafeDevDb();
    const isDirectory = candidate === paths[0] || candidate === paths[1];
    if (isDirectory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) return unsafeDevDb();
  }
  return selected;
}

/** 由本机操作者调用；只落验证码哈希，明文仅交还 CLI 输出到当前终端。 */
export function issueOfflineDevCode(
  phoneRaw: string,
  dbPath: string,
  options: { cwd?: string; env?: DevEnvironment; now?: () => number } = {}
): { phone: string; code: string; expiresAt: number } {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const selected = assertIsolatedDevDb(dbPath, cwd, env);
  const phone = phoneRaw.trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) throw new AuthError("invalid_phone", "手机号格式不正确");
  mkdirSync(path.dirname(selected), { recursive: true });
  assertIsolatedDevDb(dbPath, cwd, env);
  const db = createUserDb(selected);
  try {
    const now = (options.now ?? Date.now)();
    const code = generateCode();
    db.transaction(() => {
      const latest = db.getLatestCode(phone, "login");
      if (latest && now - latest.created_at < CODE_RESEND_INTERVAL_MS) {
        throw new AuthError("code_throttled", "验证码发送过于频繁，请 60 秒后再试", 429);
      }
      if (db.countCodesToday(phone, todayString(now)) >= CODE_DAILY_LIMIT) {
        throw new AuthError("code_daily_limit", "今日验证码已用完，请明天再试", 429);
      }
      db.insertCode({
        phone, purpose: "login", code_hash: hashCode(code), expires_at: now + CODE_TTL_MS,
        attempts: 0, created_at: now, day: todayString(now),
      });
    });
    return { phone, code, expiresAt: now + CODE_TTL_MS };
  } finally {
    db.close();
  }
}
