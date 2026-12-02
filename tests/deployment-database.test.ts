import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { checkDeploymentDatabase } from "../scripts/check-deployment-database.mjs";

// 全部为人工SQLite数据，不导入会自动建库/迁移的应用数据库入口。
const TABLES = ["users", "user_identities", "user_sessions", "user_consents", "verification_codes", "audit_logs"];
const SENTINEL = "synthetic-row-content-do-not-print";
const script = fileURLToPath(new URL("../scripts/check-deployment-database.mjs", import.meta.url));
const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const cleanupByRoot = new Map<string, Array<() => void>>();

function root(t: TestContext) {
  const folder = mkdtempSync(path.join(tmpdir(), "jiaru-deployment-db-"));
  const close: Array<() => void> = [];
  cleanupByRoot.set(folder, close);
  t.after(() => {
    for (const release of close) release();
    rmSync(folder, { recursive: true, force: true });
    cleanupByRoot.delete(folder);
  });
  return folder;
}

function fixture(folder: string) {
  const file = path.join(folder, "synthetic-user.sqlite");
  const db = new DatabaseSync(file);
  let closed = false;
  const close = () => { if (!closed) { db.close(); closed = true; } };
  const owner = [...cleanupByRoot.keys()].find(value => folder === value || folder.startsWith(value + path.sep));
  assert.ok(owner, "fixture须在本测试的独立临时目录");
  cleanupByRoot.get(owner)!.push(close);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
  for (const name of TABLES) {
    db.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL, exact_integer INTEGER, payload BLOB)`);
    db.prepare(`INSERT INTO ${name} VALUES (?, ?, ?, ?)`).run(1, `${SENTINEL}-${name}`, BigInt("9007199254740993"), Buffer.from([0, 1, 255]));
  }
  return { file, db, close };
}

function files(folder: string) {
  return Object.fromEntries(readdirSync(folder).map(name => {
    const file = path.join(folder, name);
    return [name, statSync(file).isFile() ? { bytes: statSync(file).size, sha256: digest(file) } : { directory: true }];
  }));
}

function runCli(args: string[], dbPath?: string, cwd?: string) {
  const env: Record<string, string> = {};
  for (const key of ["SystemRoot", "WINDIR", "COMSPEC", "PATH", "TEMP", "TMP"]) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  if (dbPath !== undefined) env.JIARU_DB_PATH = dbPath;
  return spawnSync(process.execPath, ["--no-warnings", script, ...args], { env, cwd, encoding: "utf8", timeout: 10_000 });
}

test("默认预检要求显式现有绝对同库路径，拒绝缺省、相对和缺失文件", async t => {
  const folder = root(t);
  const { file } = fixture(folder);
  const missing = path.join(folder, "must-not-be-created.sqlite");
  for (const [selected, configured] of [[file, undefined], [file, "relative.sqlite"], ["relative.sqlite", file], [missing, missing], [folder, folder]]) {
    await assert.rejects(() => checkDeploymentDatabase({ db: selected }, { JIARU_DB_PATH: configured }));
  }
  assert.equal(existsSync(missing), false);
});

test("同为存在的用户库也须与旧库绝对路径一致", async t => {
  const folder = root(t);
  const first = fixture(folder);
  const other = path.join(folder, "other"); mkdirSync(other);
  const second = fixture(other);
  await assert.rejects(() => checkDeploymentDatabase({ db: first.file }, { JIARU_DB_PATH: second.file }), /不同/);
});

test("只读预检保留主库与WAL已提交行，且不生成备份或恢复目录", async t => {
  const folder = root(t); const { file, db } = fixture(folder);
  assert.ok(statSync(file + "-wal").size > 0);
  const before = files(folder);
  const result = await checkDeploymentDatabase({ db: file }, { JIARU_DB_PATH: file });
  const after = files(folder);
  assert.equal(result.mode, "check");
  assert.equal(result.snapshot.tables.length, 6);
  assert.ok(result.snapshot.tables.every((table: { rows: number }) => table.rows === 1));
  assert.deepEqual(Object.keys(after), Object.keys(before));
  assert.deepEqual(after[path.basename(file)], before[path.basename(file)]);
  assert.deepEqual(after[path.basename(file) + "-wal"], before[path.basename(file) + "-wal"]);
  assert.equal(statSync(file + "-shm").size, 32768);
  t.diagnostic(`SQLite内部SHM摘要变化=${before[path.basename(file) + "-shm"]?.sha256 !== after[path.basename(file) + "-shm"]?.sha256}`);
  assert.ok(!JSON.stringify(result).includes(SENTINEL));
  assert.equal(db.prepare("SELECT value FROM user_sessions").get()?.value, `${SENTINEL}-user_sessions`);
});

test("切换工作目录后CLI仍核对同一绝对库且仅输出汇总", t => {
  const folder = root(t); const { file } = fixture(folder);
  for (const name of ["old-release", "new-release"]) {
    const cwd = path.join(folder, name); mkdirSync(cwd);
    const result = runCli(["--db", file], file, cwd);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).databasePath.toLowerCase(), file.toLowerCase());
    assert.ok(!result.stdout.includes(SENTINEL));
    assert.equal(result.stderr, "");
    assert.equal(existsSync(path.join(cwd, "data")), false);
  }
});

test("一致性备份包含未checkpoint的WAL尾行并在临时副本恢复逐表内容", async t => {
  const folder = root(t); const { file, db } = fixture(folder);
  db.exec("INSERT INTO audit_logs(id,value) VALUES (7,'synthetic-deleted-row'); DELETE FROM audit_logs WHERE id=7;");
  const backups = path.join(folder, "backups"); mkdirSync(backups);
  const before = { main: digest(file), wal: digest(file + "-wal") };
  const result = await checkDeploymentDatabase({ db: file, backupDir: backups }, { JIARU_DB_PATH: file });
  assert.equal(result.mode, "backup");
  assert.ok(typeof result.backupPath === "string");
  assert.equal(result.restoreVerified, true);
  assert.equal(digest(result.backupPath), result.backupSha256);
  assert.deepEqual({ main: digest(file), wal: digest(file + "-wal") }, before);
  const copy = new DatabaseSync(result.backupPath);
  try {
    assert.equal(copy.prepare("SELECT seq FROM sqlite_sequence WHERE name='audit_logs'").get()?.seq, 7);
    for (const name of TABLES) {
      const row = copy.prepare(`SELECT value, CAST(exact_integer AS TEXT) AS exact_integer, hex(payload) AS payload FROM ${name}`).get();
      assert.equal(row?.value, `${SENTINEL}-${name}`);
      assert.equal(row?.exact_integer, "9007199254740993");
      assert.equal(row?.payload, "0001FF");
    }
  } finally { copy.close(); }
  const produced = readdirSync(path.dirname(result.backupPath));
  assert.ok(produced.includes("verification.json"));
  assert.ok(!produced.some(name => name.startsWith("restore-verification")));
  assert.ok(!readFileSync(path.join(path.dirname(result.backupPath), "verification.json"), "utf8").includes(SENTINEL));
});

test("重复显式备份新建独占目录，旧备份与上线后新增行均保留", async t => {
  const folder = root(t); const { file, db } = fixture(folder);
  const backups = path.join(folder, "backups"); mkdirSync(backups);
  const first = await checkDeploymentDatabase({ db: file, backupDir: backups }, { JIARU_DB_PATH: file });
  assert.ok(typeof first.backupPath === "string");
  const firstHash = digest(first.backupPath);
  db.prepare("INSERT INTO audit_logs(id,value) VALUES (?,?)").run(2, "synthetic-post-release-write");
  const second = await checkDeploymentDatabase({ db: file, backupDir: backups }, { JIARU_DB_PATH: file });
  assert.ok(typeof second.backupPath === "string");
  assert.notEqual(second.backupPath, first.backupPath);
  assert.equal(digest(first.backupPath), firstHash);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs").get()?.count, 2);
  assert.equal(first.snapshot.tables.find((table: { name: string }) => table.name === "audit_logs")?.rows, 1);
  assert.equal(second.snapshot.tables.find((table: { name: string }) => table.name === "audit_logs")?.rows, 2);
});

test("空库和损坏库被拒绝且不会生成看似有效的备份", async t => {
  const folder = root(t); const backups = path.join(folder, "backups"); mkdirSync(backups);
  const empty = path.join(folder, "empty.sqlite"); new DatabaseSync(empty).close();
  const corrupt = path.join(folder, "corrupt.sqlite"); writeFileSync(corrupt, "synthetic-not-a-database");
  for (const file of [empty, corrupt]) {
    const hash = digest(file);
    await assert.rejects(() => checkDeploymentDatabase({ db: file, backupDir: backups }, { JIARU_DB_PATH: file }));
    assert.equal(digest(file), hash);
  }
  assert.deepEqual(readdirSync(backups), []);
});

test("备份根目录须已存在且为绝对目录", async t => {
  const folder = root(t); const { file } = fixture(folder);
  for (const backupDir of ["relative", path.join(folder, "missing"), file]) {
    await assert.rejects(() => checkDeploymentDatabase({ db: file, backupDir }, { JIARU_DB_PATH: file }));
  }
  assert.equal(existsSync(path.join(folder, "missing")), false);
});

test("拒绝目录别名和主库硬链接，避免WAL身份分离", async t => {
  const folder = root(t); const real = path.join(folder, "real"); mkdirSync(real);
  const { file } = fixture(real);
  const alias = path.join(folder, "alias"); symlinkSync(real, alias, process.platform === "win32" ? "junction" : "dir");
  const aliasFile = path.join(alias, path.basename(file));
  await assert.rejects(() => checkDeploymentDatabase({ db: aliasFile }, { JIARU_DB_PATH: aliasFile }), /真实绝对路径/);
  const hard = path.join(folder, "hard.sqlite"); linkSync(file, hard);
  await assert.rejects(() => checkDeploymentDatabase({ db: hard }, { JIARU_DB_PATH: hard }), /真实绝对路径/);
});

test("CLI拒绝缺参数、重复参数及任何原位恢复开关", t => {
  const folder = root(t); const { file } = fixture(folder);
  const before = digest(file);
  for (const args of [[], ["--db"], ["--db", file, "--restore", file], ["--db", file, "--db", file]]) {
    const result = runCli(args, file);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(!result.stderr.includes(SENTINEL));
  }
  assert.equal(digest(file), before);
});

test("关闭writer后的WAL库预检仅允许SQLite辅助文件变化", async t => {
  const folder = root(t); const data = fixture(folder);
  data.close();
  const before = files(folder);
  assert.deepEqual(Object.keys(before), [path.basename(data.file)]);
  const result = await checkDeploymentDatabase({ db: data.file }, { JIARU_DB_PATH: data.file });
  const after = files(folder);
  assert.equal(result.mode, "check");
  assert.deepEqual(after[path.basename(data.file)], before[path.basename(data.file)]);
  assert.ok(Object.keys(after).every(name => [path.basename(data.file), path.basename(data.file) + "-wal", path.basename(data.file) + "-shm"].includes(name)));
  const wal = path.join(folder, path.basename(data.file) + "-wal");
  if (existsSync(wal)) assert.equal(statSync(wal).size, 0);
  t.diagnostic(`关闭writer前后目录=${JSON.stringify({ before, after })}`);
});
