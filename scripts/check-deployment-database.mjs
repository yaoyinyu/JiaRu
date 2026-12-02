import { createHash } from "node:crypto";
import { chmodSync, createReadStream, lstatSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as sqlite from "node:sqlite";

const REQUIRED_TABLES = ["users", "user_identities", "user_sessions", "user_consents", "verification_codes", "audit_logs"];
const samePath = (left, right) => process.platform === "win32"
  ? left.toLowerCase() === right.toLowerCase() : left === right;
const identifier = value => `"${value.replaceAll('"', '""')}"`;
const sha256 = value => createHash("sha256").update(value).digest("hex");
async function fileSha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** 路径须显式存在；禁止默认路径、相对路径和链接导致的发布目录漂移。 */
function existingPath(value, directory = false) {
  if (typeof value !== "string" || !value || !path.isAbsolute(value) || value.includes("\0")) {
    throw new Error("数据库及备份目录须为显式的现有绝对规范路径");
  }
  const resolved = path.resolve(value);
  const stat = lstatSync(resolved);
  const canonical = realpathSync.native(resolved);
  if (stat.isSymbolicLink() || !samePath(resolved, canonical) ||
      (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
    throw new Error("请使用现有普通文件或目录的真实绝对路径，避开链接和发布目录别名");
  }
  return canonical;
}

/** 只返回表名、行数和摘要；账号、会话、验证码及审计行均不进入输出。 */
function inspectDatabase(db) {
  const integrity = db.prepare("PRAGMA integrity_check").all();
  if (integrity.length !== 1 || Object.values(integrity[0])[0] !== "ok") {
    throw new Error("数据库完整性检查失败，停止发布");
  }
  const schema = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
  const names = schema.filter(row => row.type === "table").map(row => row.name);
  if (REQUIRED_TABLES.some(name => !names.includes(name))) {
    throw new Error("用户数据库缺少必要表，停止发布；请核对现有数据库路径");
  }
  const tables = [];
  for (const name of names) {
    const columns = db.prepare(`PRAGMA table_info(${identifier(name)})`).all();
    const primary = columns.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk);
    const order = (primary.length ? primary : columns).map(column => `${identifier(column.name)} COLLATE BINARY`).join(", ");
    const statement = db.prepare(`SELECT * FROM ${identifier(name)} ORDER BY ${order}`);
    statement.setReadBigInts(true);
    const hash = createHash("sha256");
    let rows = 0;
    for (const row of statement.iterate()) {
      hash.update(JSON.stringify(row, (_key, value) => typeof value === "bigint"
        ? { integer: value.toString() } : value instanceof Uint8Array
          ? { blob: Buffer.from(value).toString("hex") } : value) + "\n");
      rows += 1;
    }
    tables.push({ name, rows, sha256: hash.digest("hex") });
  }
  const sequence = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sqlite_sequence'").get()
    ? db.prepare("SELECT name, CAST(seq AS TEXT) AS seq FROM sqlite_sequence ORDER BY name").all() : null;
  return { integrity: "ok", schemaSha256: sha256(JSON.stringify(schema)), sequenceSha256: sha256(JSON.stringify(sequence)), tables };
}

function inspectFile(file) {
  const db = new sqlite.DatabaseSync(file, { readOnly: true });
  try { return inspectDatabase(db); } finally { db.close(); }
}

/**
 * 默认仅核对；备份及恢复演练都只写显式备份根目录内的新私有目录。
 * @returns {Promise<{ok: boolean, mode: string, databasePath: string, snapshot: ReturnType<typeof inspectDatabase>, backupPath?: string, backupSha256?: string, restoreVerified?: boolean}>}
 */
export async function checkDeploymentDatabase(options, env = process.env) {
  const configured = existingPath(env.JIARU_DB_PATH);
  const expected = existingPath(options.db);
  if (!samePath(configured, expected)) {
    throw new Error("JIARU_DB_PATH 与已确认的旧用户库不同，停止发布");
  }
  const backupRoot = options.backupDir === undefined ? null : existingPath(options.backupDir, true);
  if (backupRoot && typeof sqlite.backup !== "function") {
    throw new Error("当前 Node 缺少 SQLite 备份API，请使用项目验证过的 Node 24");
  }
  const source = new sqlite.DatabaseSync(expected, { readOnly: true });
  let folder;
  let restored;
  try {
    // 同一只读快照覆盖表摘要和SQLite备份，包含已提交WAL内容。
    source.exec("BEGIN");
    const snapshot = inspectDatabase(source);
    const result = { ok: true, mode: backupRoot ? "backup" : "check", databasePath: expected, snapshot };
    if (!backupRoot) return result;
    folder = mkdtempSync(path.join(backupRoot, "jiaru-db-backup-"));
    chmodSync(folder, 0o700);
    const backupFile = path.join(folder, "user.sqlite");
    await sqlite.backup(source, backupFile);
    chmodSync(backupFile, 0o600);
    if (JSON.stringify(inspectFile(backupFile)) !== JSON.stringify(snapshot)) {
      throw new Error("备份与只读快照不一致，保留产物并停止发布");
    }
    restored = path.join(folder, "restore-verification");
    // 独占新目录；演练从不覆盖输入库、备份或现有发布数据。
    restored = mkdtempSync(restored + "-");
    const restoredFile = path.join(restored, "user.sqlite");
    const backup = new sqlite.DatabaseSync(backupFile, { readOnly: true });
    try { await sqlite.backup(backup, restoredFile); } finally { backup.close(); }
    if (JSON.stringify(inspectFile(restoredFile)) !== JSON.stringify(snapshot)) {
      throw new Error("临时恢复副本不一致，保留产物并停止发布");
    }
    const backupResult = { ...result, backupPath: backupFile, backupSha256: await fileSha256(backupFile), restoreVerified: true };
    writeFileSync(path.join(folder, "verification.json"), JSON.stringify(backupResult, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    // 仅清理本工具创建的临时演练文件，备份及核验摘要永久保留。
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      try { unlinkSync(restoredFile + suffix); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    rmdirSync(restored);
    return backupResult;
  } catch (error) {
    if (folder) throw new Error(`数据库预检或备份失败，保留诊断目录 ${folder}；输入库未被恢复覆盖`, { cause: error });
    throw error;
  } finally {
    source.close();
  }
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index] === "--db" ? "db" : args[index] === "--backup-dir" ? "backupDir" : null;
    if (!key || key in options || !args[index + 1] || args[index + 1].startsWith("--")) {
      throw new Error("用法：node scripts/check-deployment-database.mjs --db <现有绝对数据库路径> [--backup-dir <现有绝对备份目录>]");
    }
    options[key] = args[index + 1];
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(await checkDeploymentDatabase(parseArgs(process.argv.slice(2))), null, 2));
  } catch (error) {
    // 不输出SQLite行内容、环境变量或底层诊断中的业务数据。
    console.error(error instanceof Error ? error.message : "数据库部署预检失败");
    process.exitCode = 1;
  }
}
