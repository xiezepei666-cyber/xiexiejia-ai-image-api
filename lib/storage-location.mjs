import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { userErrorMessage } from '../public/error-messages.mjs';

export const DEFAULT_LOCATION_FILE = 'E:/AIData/CreationStudioReview/creation-studio-location.json';
const ROOTS = '.storage-roots.json', MOVED = '.storage-moved.json', MOVING = '.storage-migrating.json', OWNER = '.storage-copy-owner.json';
const aliasesByRoot = new Map();
const fail = message => Object.assign(new Error(message), { status: 422 });
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const same = (a, b) => key(a) === key(b);
const inside = (root, value) => same(root, value) || key(value).startsWith(key(root) + path.sep);
const alive = pid => { if (!Number.isInteger(pid) || pid < 1) return false; try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } };
function json(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (error) { if (error.code === 'ENOENT') return null; throw fail(`无法读取存储配置 ${path.basename(file)}：${error.message}`); } }
function local(value) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value)) throw fail('存储位置须为本机绝对路径');
  value = value.trim();
  if (process.platform === 'win32' ? !/^[a-z]:[\\/]/i.test(value) || /[<>"|?*:]/.test(value.slice(2)) : !path.isAbsolute(value) || value.startsWith('//')) throw fail('存储位置须为本机绝对路径');
  const result = path.resolve(value); if (result === path.parse(result).root) throw fail('请选择具体文件夹，不能使用盘符根目录');
  return result;
}
function physical(value) { const result = fs.realpathSync(local(value)); if (!fs.statSync(result).isDirectory()) throw fail('数据目录不是文件夹'); return result; }
function configPath(file = DEFAULT_LOCATION_FILE) {
  file = local(file);
  let existing = file; while (!fs.existsSync(existing)) existing = path.dirname(existing);
  const resolved = path.join(fs.realpathSync(existing), path.relative(existing, file));
  if (process.platform === 'win32' && same(file, DEFAULT_LOCATION_FILE) && path.parse(resolved).root.toUpperCase() !== 'E:\\') throw fail('源码存储配置的物理位置必须位于 E 盘');
  return resolved;
}
function atomicJson(file, value, beforeCommit) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const transaction = /^[a-f0-9-]{36}$/.test(value?.migrationId || '') ? value.migrationId : 'config';
  const temp = `${file}.${transaction}.${process.pid}.${randomUUID()}.tmp`; let handle;
  try {
    handle = fs.openSync(temp, 'wx'); fs.writeFileSync(handle, JSON.stringify(value, null, 2)); fs.fsyncSync(handle); fs.closeSync(handle); handle = undefined;
    beforeCommit?.(file, value); fs.renameSync(temp, file);
  } finally { if (handle !== undefined) fs.closeSync(handle); if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}
function lock(identity, action, sharedRootLock = false) {
  // Keep existing E-drive lock identities. On computers without E:, all
  // installations of the same physical data root share a sibling lock folder,
  // independently of their per-install temp paths and outside the copied root.
  const commonRootLock = sharedRootLock && process.platform === 'win32' && !fs.existsSync('E:/')
    ? path.join(path.dirname(identity.slice('root:'.length)), '.creation-storage-locks') : 'E:/Temp/CreationStudioReview';
  const temporary = sharedRootLock ? commonRootLock : process.env.STUDIO_TEMP_DIR || 'E:/Temp/CreationStudioReview'; fs.mkdirSync(temporary, { recursive: true });
  const directory = physical(temporary);
  const file = path.join(directory, `creation-storage-lock-${createHash('sha256').update(identity).digest('hex')}.sqlite3`);
  const db = new DatabaseSync(file); let transaction = false;
  try {
    db.exec('PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS owner(id INTEGER PRIMARY KEY CHECK(id=1),pid INTEGER NOT NULL); BEGIN IMMEDIATE'); transaction = true;
    db.prepare('INSERT INTO owner VALUES(1,?) ON CONFLICT(id) DO UPDATE SET pid=excluded.pid').run(process.pid);
    const result = action(); db.exec('COMMIT'); transaction = false; return result;
  } catch (error) {
    if (transaction) try { db.exec('ROLLBACK'); } catch {}
    if ([5, 6].includes(Number(error.errcode) & 255)) throw fail('另一进程正在处理存储位置，请稍后重试');
    throw error;
  } finally { db.close(); }
}
function rootLocks(roots, action) {
  const identities = [...new Set(roots.map(key))].sort();
  const acquire = index => index === identities.length ? action() : lock(`root:${identities[index]}`, () => acquire(index + 1), true);
  return acquire(0);
}
export function withStorageRootLock(root, action) { return rootLocks([physical(root)], action); }
export function readStorageLocation({ configFile = DEFAULT_LOCATION_FILE, currentRoot } = {}) {
  const file = configPath(configFile), stored = json(file);
  if (stored && stored.schema !== 1) throw fail('存储位置配置版本不受支持');
  const value = stored || { schema: 1, dataDir: local(currentRoot) };
  if (!value.dataDir) throw fail('存储配置缺少数据目录');
  return { ...value, dataDir: local(value.dataDir), pendingDataDir: value.pendingDataDir ? local(value.pendingDataDir) : null, migrationId: value.migrationId || null };
}
export function assertStorageRootActive(root) {
  const moved = json(path.join(root, MOVED));
  if (moved) throw fail(`此数据目录已迁移，请使用原启动器打开新位置：${moved.dataDir || '请检查存储配置'}`);
  if (json(path.join(root, MOVING))) throw fail('数据目录正在离线迁移，请使用原启动器完成恢复后再打开');
}
function rootsInfo(root) {
  const value = json(path.join(root, ROOTS));
  if (!value) return { schema: 1, oldRoots: [] };
  if (value.schema !== 1 || !Array.isArray(value.oldRoots) || value.oldRoots.some(item => typeof item !== 'string')) throw fail('历史数据目录映射损坏，请恢复备份');
  value.oldRoots.forEach(local);
  return value;
}
export function resolveStoredDirectory(root, directory) {
  if (typeof directory !== 'string' || !directory) return directory;
  // Leave invalid/relative input to the caller's existing validation; resolving it here could accept it.
  if (process.platform === 'win32' ? !/^[a-z]:[\\/]/i.test(directory) : !path.isAbsolute(directory) || directory.startsWith('//')) return directory;
  const current = local(root), target = path.resolve(directory), cacheKey = key(current);
  if (!aliasesByRoot.has(cacheKey)) aliasesByRoot.set(cacheKey, rootsInfo(current).oldRoots.sort((a, b) => b.length - a.length));
  const previous = aliasesByRoot.get(cacheKey).find(old => inside(old, target));
  return previous ? path.join(current, path.relative(previous, target)) : directory;
}
function checkIdle(root, { allowOwnInstance = false, migrationId } = {}) {
  const moved = json(path.join(root, MOVED));
  if (moved && moved.migrationId !== migrationId) assertStorageRootActive(root);
  const moving = json(path.join(root, MOVING));
  if (moving && moving.migrationId !== migrationId) assertStorageRootActive(root);
  const marker = json(path.join(root, 'instance.lock'));
  if (marker && (!Number.isInteger(marker.pid) || alive(marker.pid) && !(allowOwnInstance && marker.pid === process.pid))) throw fail('数据目录仍有运行中的实例，请先安全退出');
  const database = path.join(root, 'studio.sqlite3');
  if (!fs.existsSync(database)) return;
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw fail('数据完整性检查失败，未迁移');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    if (tables.has('instance_lease')) {
      const owner = db.prepare('SELECT pid FROM instance_lease WHERE id=1').get();
      if (owner && alive(owner.pid) && !(allowOwnInstance && owner.pid === process.pid)) throw fail('数据库租约仍由运行中的进程持有，请先安全退出');
    }
    if (tables.has('tasks') && db.prepare("SELECT 1 FROM tasks WHERE status IN ('queued','running') LIMIT 1").get()) throw fail('还有排队或运行中的任务，请完成后再修改数据位置');
    if (tables.has('prompt_analyses') && db.prepare("SELECT 1 FROM prompt_analyses WHERE status='running' LIMIT 1").get()) throw fail('还有运行中的识图，请完成后再修改数据位置');
  } finally { db.close(); }
}
function destinations(source, target) {
  if (same(source, target)) throw fail('新数据目录与当前目录相同');
  if (inside(source, target) || inside(target, source)) throw fail('新旧数据目录不能互相包含');
}
export function stageStorageLocation({ configFile = DEFAULT_LOCATION_FILE, currentRoot, targetRoot } = {}) {
  const file = configPath(configFile);
  return lock(`config:${key(file)}`, () => {
    const value = readStorageLocation({ configFile: file, currentRoot }), source = physical(currentRoot), target = physical(targetRoot);
    return rootLocks([source, target], () => {
    if (!same(value.dataDir, source)) throw fail('数据位置已改变，请刷新页面后重试');
    checkIdle(source, { allowOwnInstance: true });
    if (same(source, target)) {
      if (!value.pendingDataDir) return { ...value, dataDir: source, pendingDataDir: null };
      const cancelled = { ...value, dataDir: source, pendingDataDir: null }; atomicJson(file, cancelled); return cancelled;
    }
    destinations(source, target);
    if (inside(source, file) || inside(target, file)) throw fail('启动位置配置不能存放在新旧数据目录内部');
    if (value.pendingDataDir && same(value.pendingDataDir, target)) return value;
    if (fs.readdirSync(target).length) throw fail('新数据目录必须为空，不能覆盖已有文件');
    const next = { ...value, schema: 1, dataDir: source, pendingDataDir: target, migrationId: randomUUID() };
    atomicJson(file, next); return next;
    });
  });
}
function fileHash(file) {
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024), handle = fs.openSync(file, 'r');
  try { for (;;) { const size = fs.readSync(handle, buffer, 0, buffer.length, null); if (!size) break; hash.update(buffer.subarray(0, size)); } } finally { fs.closeSync(handle); }
  return hash.digest('hex');
}
function manifest(root) {
  const files = [], directories = [];
  function visit(directory, relative = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (!relative && [MOVED, MOVING, OWNER].includes(entry.name)) continue;
      const name = path.join(relative, entry.name), absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw fail('数据树包含链接，无法安全离线复制，请先检查存储结构');
      if (entry.isDirectory()) { directories.push(name); visit(absolute, name); }
      else if (entry.isFile()) files.push({ name, size: fs.statSync(absolute).size, hash: fileHash(absolute) });
      else throw fail('数据树包含不支持的文件类型');
    }
  }
  visit(root); return { directories, files };
}
const equalManifest = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function copyOwned(source, destination, expected, migrationId, kind, hooks) {
  if (fs.existsSync(destination) && fs.lstatSync(destination).isSymbolicLink()) throw fail(`${kind}目录不能为链接`);
  fs.mkdirSync(destination, { recursive: true });
  cleanMarkerTemps(destination, migrationId);
  const owner = json(path.join(destination, OWNER));
  if (owner?.migrationId !== migrationId) {
    if (fs.readdirSync(destination).length) throw fail(`${kind}目录已有其他内容，未覆盖`);
    atomicJson(path.join(destination, OWNER), { migrationId });
  }
  // Inspect an interrupted copy before writing through any existing child paths.
  manifest(destination);
  for (const directory of expected.directories) fs.mkdirSync(path.join(destination, directory), { recursive: true });
  for (const entry of expected.files) {
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (fs.existsSync(to) && fs.statSync(to).size === entry.size && fileHash(to) === entry.hash) continue;
    if (hooks.copyFile) hooks.copyFile(from, to, kind); else fs.copyFileSync(from, to);
  }
  if (!equalManifest(manifest(destination), expected)) throw fail(`${kind}文件校验失败，原数据未删除`);
}
function ownedMarker(root, id) { return json(path.join(root, MOVED))?.migrationId === id; }
function cleanMarkerTemps(root, id) {
  if (!fs.existsSync(root)) return;
  for (const name of fs.readdirSync(root)) for (const reserved of [ROOTS, MOVED, MOVING, OWNER]) {
    const prefix = `${reserved}.${id}.`;
    if (name.startsWith(prefix) && /^\d+\.[a-f0-9-]{36}\.tmp$/.test(name.slice(prefix.length))) {
      const file = path.join(root, name);
      if (!fs.lstatSync(file).isFile()) throw fail('迁移标记临时文件类型异常，未清理');
      fs.unlinkSync(file);
    }
  }
}
function sameBusinessFiles(actual, expected) {
  const strip = value => ({ directories: value.directories, files: value.files.filter(entry => entry.name !== ROOTS) });
  return equalManifest(strip(actual), strip(expected));
}
function finishCommitted(value, file) {
  const moving = json(path.join(value.dataDir, MOVING));
  if (!moving) { assertStorageRootActive(value.dataDir); return { ...value, migrated: false }; }
  const journalFile = `${file}.migration.json`, journal = json(journalFile), id = value.migrationId;
  if (!id || moving.migrationId !== id || journal?.migrationId !== id || !same(journal.target, value.dataDir)) throw fail('目录迁移尚未完成，请使用原启动配置恢复');
  return rootLocks([journal.source, journal.target], () => {
    cleanMarkerTemps(journal.source, id); cleanMarkerTemps(journal.target, id);
    const marker = json(path.join(journal.source, MOVED));
    if (marker?.migrationId !== id || !same(marker.dataDir, journal.target)) throw fail('迁移提交记录不完整，未解除目录保护');
    checkIdle(journal.source, { migrationId: id }); checkIdle(journal.target, { migrationId: id });
    if (rootsInfo(journal.target).migrationId !== id || !sameBusinessFiles(manifest(journal.target), journal.manifest)) throw fail('迁移提交后的目标校验失败，未解除目录保护');
    atomicJson(journalFile, { ...journal, phase: 'committed', ownerPid: process.pid });
    if (json(path.join(journal.source, MOVING))?.migrationId === id) fs.unlinkSync(path.join(journal.source, MOVING));
    fs.unlinkSync(path.join(journal.target, MOVING));
    return { ...value, migrated: true, recovered: true, backupDir: journal.backup };
  });
}

export function applyStorageLocation({ configFile = DEFAULT_LOCATION_FILE, currentRoot, backupRoot = 'E:/AIData/CreationStudioReview/Sealed', testHooks = {} } = {}) {
  const file = configPath(configFile);
  return lock(`config:${key(file)}`, () => {
    const original = readStorageLocation({ configFile: file, currentRoot });
    if (!original.pendingDataDir) return finishCommitted(original, file);
    const id = original.migrationId;
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw fail('待迁移配置缺少有效迁移标识');
    const source = physical(original.dataDir), target = local(original.pendingDataDir), journalFile = `${file}.migration.json`;
    return rootLocks([source, target], () => {
    cleanMarkerTemps(source, id); cleanMarkerTemps(target, id);
    destinations(source, target); checkIdle(source, { migrationId: id });
    if (inside(source, file) || inside(target, file)) throw fail('启动位置配置不能存放在新旧数据目录内部');
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw fail('新数据目录不能为链接');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!same(fs.realpathSync(path.dirname(target)), path.dirname(target))) throw fail('目标父目录物理位置改变，请重新选择');
    let journal = json(journalFile);
    if (journal?.migrationId !== id) {
      if (fs.existsSync(target) && fs.readdirSync(target).length) throw fail('新数据目录已有文件，未迁移');
      fs.mkdirSync(backupRoot, { recursive: true }); const backupHome = physical(backupRoot);
      if (inside(source, backupHome) || inside(target, backupHome)) throw fail('备份目录不能放在新旧数据目录内部');
      journal = { schema: 1, migrationId: id, source, target, staging: path.join(path.dirname(target), `.${path.basename(target)}.storage-migration-${id}`), backup: path.join(backupHome, `creation-studio-before-storage-${id}`), phase: 'prepared', manifest: manifest(source) };
    }
    if (!same(journal.source, source) || !same(journal.target, target) || journal.staging !== path.join(path.dirname(target), `.${path.basename(target)}.storage-migration-${id}`)) throw fail('迁移恢复记录与当前配置不符');
    journal.ownerPid = process.pid;
    const phase = name => { journal.phase = name; atomicJson(journalFile, journal); testHooks.onPhase?.(name, { ...journal }); };
    let pointerCommitted = false;
    try {
      if (!equalManifest(manifest(source), journal.manifest)) throw fail('原数据在上次迁移后发生变化，未覆盖任何数据');
      atomicJson(path.join(source, MOVING), { schema: 1, migrationId: id, ownerPid: process.pid });
      // Starters check this barrier again inside their lease transaction; then this recheck catches any prior owner.
      checkIdle(source, { migrationId: id });
      phase(journal.phase);
      copyOwned(source, journal.backup, journal.manifest, id, '备份', testHooks); phase('backup-verified');
      const published = json(path.join(target, ROOTS))?.migrationId === id;
      if (!published) {
        if (fs.existsSync(target) && fs.readdirSync(target).length) throw fail('新数据目录已有其他文件，未覆盖');
        copyOwned(source, journal.staging, journal.manifest, id, '目标', testHooks); phase('target-verified');
        const aliases = [...new Set([...rootsInfo(source).oldRoots, source])];
        atomicJson(path.join(journal.staging, ROOTS), { schema: 1, oldRoots: aliases, migrationId: id });
        atomicJson(path.join(journal.staging, MOVING), { schema: 1, migrationId: id, ownerPid: process.pid });
        if (fs.existsSync(target)) fs.rmdirSync(target);
        fs.renameSync(journal.staging, target);
        fs.unlinkSync(path.join(target, OWNER)); phase('target-published');
      }
      if (json(path.join(target, OWNER))?.migrationId === id) fs.unlinkSync(path.join(target, OWNER));
      // The only intentional content change is the root-alias metadata; business bytes stay unchanged.
      const expected = journal.manifest, actual = manifest(target);
      if (!sameBusinessFiles(actual, expected)) throw fail('新数据目录复核失败，未切换位置');
      checkIdle(target, { migrationId: id }); checkIdle(source, { migrationId: id });
      if (!equalManifest(manifest(source), expected)) throw fail('原数据在复制期间发生变化，未切换位置');
      atomicJson(path.join(source, MOVED), { schema: 1, migrationId: id, dataDir: target }); phase('source-marked');
      const next = { ...original, dataDir: target, pendingDataDir: null, migrationId: id };
      atomicJson(file, next, testHooks.beforeConfigCommit); pointerCommitted = true;
      phase('committed'); fs.unlinkSync(path.join(source, MOVING));
      // Nothing that can roll back the pointer runs after exposing the committed target.
      fs.unlinkSync(path.join(target, MOVING)); return { ...next, migrated: true, backupDir: journal.backup };
    } catch (error) {
      // Restore the launch pointer before allowing the old root to open again.
      if (pointerCommitted) atomicJson(file, original);
      if (ownedMarker(source, id)) fs.unlinkSync(path.join(source, MOVED));
      if (json(path.join(source, MOVING))?.migrationId === id) fs.unlinkSync(path.join(source, MOVING));
      throw error;
    }
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2); if (args.shift() !== 'apply') throw fail('用法：apply --config 配置绝对路径 --root 当前数据绝对路径');
    const options = {}; while (args.length) { const flag = args.shift(), value = args.shift(); if (!['--config', '--root'].includes(flag) || !value) throw fail('无效的启动存储参数'); options[flag === '--config' ? 'configFile' : 'currentRoot'] = value; }
    console.log(JSON.stringify(applyStorageLocation(options)));
  } catch (error) { console.error(userErrorMessage(error)); process.exitCode = 1; }
}
