import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';
import { downloadNameWithSuffix, watermarkDownloadName } from './downloads.mjs';
import { fail, hash } from './store.mjs';
import { watermarkDirectoryIdentity } from './watermark-directory.mjs';

export { watermarkDirectoryIdentity } from './watermark-directory.mjs';

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const identity = info => `${info.dev}:${info.ino}:${info.birthtimeNs}`;
function fileInfo(path) {
  try { return lstatSync(path, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function journalFor(row) {
  if (!row.apply_json) return { mode: 'watermark-results', files: {} };
  const journal = JSON.parse(row.apply_json);
  if (journal?.mode !== 'watermark-results' || !journal.files) throw fail('水印结果保存记录无效', 409);
  return journal;
}

// Keep the generated asset in the studio. This journal tracks its separately
// named copy beside the source, so saving it can be resumed without an API call.
export class WatermarkResults {
  constructor(store, { sourceDirectory }) {
    this.store = store;
    this.sourceDirectory = sourceDirectory;
    this.getSource = store.db.prepare('SELECT * FROM processing_sources WHERE id=?');
    this.updateJournal = store.db.prepare('UPDATE processing_sources SET apply_json=? WHERE id=?');
  }

  status(row, task) {
    const file = journalFor(row).files[task.id];
    if (!file) return { status: 'pending' };
    const { status, path, error, review } = file;
    if (review === 'deleted') return { status: 'deleted', review };
    return { status: review === 'deleting' ? 'failed' : status, ...(path ? { path } : {}), ...(error ? { error } : {}), ...(review ? { review } : {}) };
  }

  changeReview(row, sourceDir, task, action) {
    const journal = journalFor(row), file = journal.files[task.id];
    if (file?.status !== 'saved' || (file.review || 'pending') !== (action === 'undo' ? 'approved' : 'pending')) throw fail('此图片状态已变化，请刷新后再审图', 409);
    if (action === 'delete') this.#checkOwned(file, this.destination(row, sourceDir, journal));
    file.review = { approve: 'approved', undo: 'pending', delete: 'deleting' }[action];
    this.updateJournal.run(JSON.stringify(journal), row.id);
    if (action === 'delete') this.publish(row, sourceDir, task);
  }

  prepareReplacement(row, sourceDir, task, successorId) {
    const journal = journalFor(row), file = journal.files[task.id];
    if (file?.status !== 'saved' || (file.review && file.review !== 'pending')) throw fail('此图片状态已变化，请刷新后再审图', 409);
    this.#checkOwned(file, this.destination(row, sourceDir, journal));
    journal.files[successorId] = { status: 'pending', replaces: task.id };
    this.updateJournal.run(JSON.stringify(journal), row.id);
  }

  destination(row, sourceDir, journal = journalFor(row)) {
    const root = this.sourceDirectory(sourceDir), directory = dirname(row.source_path);
    const identity = watermarkDirectoryIdentity(directory);
    if (!samePath(resolve(root, row.relative_path), row.source_path) || (journal.directoryIdentity && identity !== journal.directoryIdentity)) {
      throw fail('原图所在文件夹位置已变化，请恢复原文件夹后再试', 409);
    }
    return { directory, identity };
  }

  publish(row, sourceDir, task) {
    if (!task.outputs.length) return { status: 'pending' };
    row = this.getSource.get(row.id);
    const journal = journalFor(row), previous = journal.files[task.id];
    if (previous?.status === 'saved' && previous.review !== 'deleting') return this.status(row, task);
    let record = { assetId: task.outputs[0], ...previous };
    const persist = value => {
      journal.files[task.id] = record = value;
      this.updateJournal.run(JSON.stringify(journal), row.id);
    };
    try {
      if (task.mode !== 'watermark' || task.outputs.length !== 1 || record.assetId !== task.outputs[0]) throw fail('水印结果与原任务不一致', 409);
      const destination = this.destination(row, sourceDir, journal), { directory, identity: originalDirectory } = destination;
      if (record.review === 'deleting') {
        this.#removeOwned(record, destination);
        persist({ ...record, review: 'deleted', error: '' });
        return { status: 'deleted' };
      }
      const asset = this.store.asset(record.assetId), name = watermarkDownloadName(task.request.ratio, asset.ext);
      if (!name || !['png', 'jpg', 'jpeg', 'webp'].includes(asset.ext)) throw fail('水印结果格式无效', 422);
      const bytes = this.#assetBytes(asset), replaced = journal.files[record.replaces];
      if (replaced && extname(replaced.path).toLowerCase() === extname(name)) {
        this.#replace(replaced, record, destination, bytes, persist);
        return { status: 'saved', path: replaced.path };
      }
      if (replaced) this.#checkOwned(replaced, destination);
      for (let suffix = record.suffix || 1; suffix <= 10000; suffix++) {
        const path = join(directory, downloadNameWithSuffix(name, suffix));
        const existing = fileInfo(path);
        const owned = samePath(path, record.path || '') && existing?.isFile() && record.identity === identity(existing);
        if (existing && !owned) continue;
        if (watermarkDirectoryIdentity(directory) !== originalDirectory) throw fail('保存文件夹位置已变化，请核对后再试', 409);
        if (!owned) persist({ ...record, identity: undefined, status: 'pending', path, suffix });
        if (!this.#write(path, bytes, originalDirectory, owned ? record.identity : null, fileIdentity => persist({ ...record, identity: fileIdentity }))) continue;
        if (replaced) this.#removeOwned(replaced, destination);
        persist({ ...record, status: 'saved', error: '' });
        return { status: 'saved', path };
      }
      throw fail('同名水印结果过多，请整理对应文件夹后补保存', 409);
    } catch (error) {
      const message = error.status ? error.message : record.review === 'deleting' ? '无法删除成图，请检查文件权限后重试' : '无法写入原图所在文件夹，请检查路径、权限和磁盘空间后补保存';
      persist({ ...record, status: record.review === 'deleting' ? 'saved' : 'failed', error: message });
      return { status: 'failed', path: record.path, error: message };
    }
  }

  #assetBytes(asset) {
    const source = this.store.assetPath(asset), info = fileInfo(source);
    if (!info?.isFile() || info.size !== BigInt(asset.bytes) || asset.bytes > 40 * 1024 * 1024) throw fail('已生成图片已丢失或发生变化', 422);
    const bytes = readFileSync(source);
    const storage = asset.storage_dir && process.platform === 'win32' ? asset.storage_dir.toLowerCase() : asset.storage_dir;
    const domain = storage ? `${asset.folder}\0${storage}\0` : asset.folder;
    if (hash(Buffer.concat([Buffer.from(domain), bytes])) !== asset.id) throw fail('已生成图片已发生变化', 422);
    return bytes;
  }

  #checkOwned(record, { directory, identity: originalDirectory }) {
    if (!record.path || !samePath(dirname(record.path), directory) || watermarkDirectoryIdentity(directory) !== originalDirectory) throw fail('成图保存位置已变化，请核对文件夹', 409);
    const info = fileInfo(record.path);
    if (!info) return false;
    const asset = this.store.asset(record.assetId);
    if (!info.isFile() || identity(info) !== record.identity || info.size !== BigInt(asset.bytes) || !readFileSync(record.path).equals(this.#assetBytes(asset))) throw fail('磁盘上的成图已被修改，请恢复原文件或手动移出后再操作', 409);
    return true;
  }

  #removeOwned(record, destination) {
    if (this.#checkOwned(record, destination)) unlinkSync(record.path);
  }

  #replace(old, record, destination, bytes, persist) {
    const { directory, identity: originalDirectory } = destination, path = old.path;
    const saved = () => persist({ assetId: record.assetId, status: 'saved', path, identity: record.stageIdentity, suffix: old.suffix });
    const existing = fileInfo(path);
    if (existing?.isFile() && record.stageIdentity === identity(existing) && existing.size === BigInt(bytes.length) && readFileSync(path).equals(bytes)) {
      const stage = fileInfo(record.stagePath);
      if (stage?.isFile() && identity(stage) === record.stageIdentity) unlinkSync(record.stagePath);
      saved();return;
    }
    this.#checkOwned(old, destination);
    let { stagePath, stageIdentity } = record;
    if (!stagePath || (!stageIdentity && fileInfo(stagePath))) {
      stagePath = join(directory, `.watermark-${randomUUID()}.tmp`);
      record = { ...record, stagePath };persist(record);
    }
    if (!this.#write(stagePath, bytes, originalDirectory, stageIdentity, value => {
      stageIdentity = value;record = { ...record, stageIdentity };persist(record);
    })) throw fail('替换暂存文件已变化，请核对原图所在文件夹', 409);
    if (this.#checkOwned(old, destination)) renameSync(stagePath, path);
    else { linkSync(stagePath, path);unlinkSync(stagePath); }
    saved();
  }

  #write(path, bytes, directoryIdentity, knownIdentity, claim) {
    let descriptor;
    try {
      descriptor = openSync(path, knownIdentity ? 'r+' : 'wx');
    } catch (error) {
      if (error.code === 'EEXIST' || (knownIdentity && error.code === 'ENOENT')) return false;
      throw error;
    }
    try {
      if (watermarkDirectoryIdentity(dirname(path)) !== directoryIdentity) throw fail('保存文件夹位置已变化，请核对后再试', 409);
      const info = fstatSync(descriptor, { bigint: true });
      const fileIdentity = identity(info);
      if (!info.isFile() || (knownIdentity && knownIdentity !== fileIdentity)) return false;
      if (info.size > BigInt(bytes.length)) return false;
      let offset = Number(info.size);
      if (knownIdentity) {
        // Resume only the bytes already written to the same file we created.
        // A different file or content is a name collision, even after restart.
        if (!bytes.subarray(0, offset).equals(readFileSync(descriptor))) return false;
      } else {
        claim(fileIdentity);
      }
      while (offset < bytes.length) {
        const written = writeSync(descriptor, bytes, offset, bytes.length - offset, offset);
        if (written <= 0) throw fail('水印图片写入未完成，请补保存', 422);
        offset += written;
      }
      fsyncSync(descriptor);
      return true;
    } finally {
      closeSync(descriptor);
    }
  }
}
