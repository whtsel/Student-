import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tools, install, check } from './shop/tool-check.mjs';

export function createShop(root, reports) {
  const managed = resolve(root, 'installed-tools');
  let busy = false;
  const failure = message => ({ ok: false, error: { message } });
  async function local(path) {
    const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!info) return false;
    if (info.isSymbolicLink() || (await realpath(path)).toLowerCase() !== path.toLowerCase()) throw new Error('Unexpected linked tool path.');
    return true;
  }
  const directory = entry => join(managed, `${entry.id}-${entry.version}`);
  return async function shop(action, input, signal) {
    if (action === 'shop.list') {
      let report;
      try { report = JSON.parse(await readFile(join(reports, 'status', 'tool-status.json'), 'utf8')); } catch { /* not published yet */ }
      const entries = await Promise.all(tools.map(async ({ id, name, kind, version, source, sha256, bytes, format, note, entry }) => {
        const checked = report?.platform === 'win32-x64' && Array.isArray(report.rows)
          ? report.rows.find(row => row.id === id && row.version === version && row.sha256 === sha256 && ['Runs', 'Verified'].includes(row.level)) : null;
        const installed = format === 'zip' && await local(directory({ id, version })) && await local(join(directory({ id, version }), entry));
        return { id, name, kind, version, source, bytes, note, level: checked?.level ?? 'Listed', installed,
          installable: format === 'zip' && process.platform === 'win32' && process.arch === 'x64', checkedAt: checked ? report.checkedAt : null };
      }));
      return { ok: true, entries };
    }
    if (!['shop.install', 'shop.verify', 'shop.remove'].includes(action)) return failure('Unknown shop action.');
    const entry = tools.find(item => item.id === input.id && item.format === 'zip');
    if (!entry) return failure('No supported portable installer for this entry.');
    const dest = directory(entry);
    if (input.confirmed !== true) {
      return { ok: true, confirmationRequired: true, disclosure: action === 'shop.install'
        ? `Download ${entry.name} ${entry.version} from its release (${entry.bytes.toLocaleString()} bytes), check its pinned SHA-256, unpack with local Python, and run its fixture in a temporary directory? Installs only under ${managed}. Verified downloads are not a security sandbox.`
        : action === 'shop.verify' ? `Run ${entry.name} on disposable local fixtures? This will execute the installed binary.`
        : `Remove SUN’s managed copy of ${entry.name} ${entry.version}? Existing system installations will not be changed.` };
    }
    if (busy) return failure('Another shop operation is running.');
    busy = true;
    let scratch;
    try {
      signal.throwIfAborted();
      await mkdir(managed, { recursive: true });
      await local(managed);
      const exists = await local(dest);
      if (action === 'shop.remove') {
        if (exists) await rm(dest, { recursive: true });
        return { ok: true, notice: exists ? 'SUN’s managed copy was removed.' : 'No managed copy to remove.' };
      }
      if (action === 'shop.verify') {
        if (!exists || !await local(join(dest, entry.entry))) return failure('The installed executable is missing.');
        const result = await check(entry, dest, signal);
        return { ok: true, notice: `${result.level}: ${result.detail}` };
      }
      if (exists) return failure('That version is already installed. Use Verify or Remove.');
      scratch = await mkdtemp(join(managed, '.setup-'));
      const staged = join(scratch, 'tool');
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
      await install(entry, staged, deadline);
      const result = await check(entry, staged, deadline);
      if (result.level !== 'Verified') return failure(`${result.level}: ${result.detail} No copy was installed.`);
      deadline.throwIfAborted();
      await rename(staged, dest);
      return { ok: true, notice: `Ready: ${entry.name} passed its local fixture. Executable: ${join(dest, entry.entry)}` };
    } catch {
      return failure('Shop operation failed. Check that Python is on PATH, disk space is available, and the release is reachable.');
    } finally {
      try { if (scratch) await rm(scratch, { recursive: true, force: true }); } finally { busy = false; }
    }
  };
}
