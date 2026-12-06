import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';

export const codexVersion = '0.174.0';
const digests = {
  'x86_64-pc-windows-msvc': '046e192bf216ee99937a2fbfec376446a1aa3fc4983099e5f7b2f037c76b7bee',
  'aarch64-apple-darwin': '60613f4f92d319ffc3065b8c07bb1339069eaec7b8e29050c69aed1f59224ef5',
  'x86_64-apple-darwin': 'e42d50f29bdc504ea98813f3057a03a56b806b1ad972a389b27bd86a528bfa2b',
};

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function bundleCodex(root, runtime, target) {
  const digest = digests[target];
  if (!digest) throw new Error('Unsupported Codex target: ' + target);
  const asset = 'codex-package-' + target + '.tar.gz';
  const cache = path.join(root, 'src-tauri', 'target', 'codex-downloads');
  fs.mkdirSync(cache, { recursive: true });
  const archive = path.join(cache, codexVersion + '-' + asset);
  if (!fs.existsSync(archive) || await sha256(archive) !== digest) {
    const partial = path.join(cache, randomUUID() + '.part');
    try {
      const url = 'https://github.com/openai/codex/releases/download/rust-v' + codexVersion + '/' + asset;
      const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
      if (!response.ok || !response.body) throw new Error('Codex download failed: HTTP ' + response.status);
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(partial, { flags: 'wx' }));
      if (await sha256(partial) !== digest) throw new Error('Codex release SHA-256 mismatch');
      fs.renameSync(partial, archive);
    } finally {
      fs.rmSync(partial, { force: true });
    }
  }
  fs.mkdirSync(runtime);
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
  const extracted = spawnSync(tar, ['-xzf', archive, '-C', runtime], { stdio: 'inherit' });
  if (extracted.error) throw extracted.error;
  if (extracted.status !== 0) throw new Error('Codex package extraction failed');
  const manifest = JSON.parse(fs.readFileSync(path.join(runtime, 'codex-package.json'), 'utf8'));
  const windows = target === 'x86_64-pc-windows-msvc';
  const ext = windows ? '.exe' : '';
  if (manifest.layoutVersion !== 1 || manifest.version !== codexVersion || manifest.target !== target ||
      manifest.variant !== 'codex' || manifest.entrypoint !== 'bin/codex' + ext ||
      manifest.execServer !== 'bin/codex-exec-server' + ext || manifest.pathDir !== 'codex-path' || manifest.resourcesDir !== 'codex-resources') {
    throw new Error('Unexpected official Codex package layout');
  }
  const executables = [manifest.entrypoint, manifest.execServer, 'bin/codex-code-mode-host' + ext, 'codex-path/rg' + ext];
  const extra = windows ? ['codex-resources/codex-command-runner.exe', 'codex-resources/codex-windows-sandbox-setup.exe']
    : ['codex-resources/voice/bin/codex-voice-host', 'codex-resources/voice/NOTICE.md', 'codex-resources/voice/licenses/LGPL-2.1.txt'];
  for (const file of [...executables, ...extra]) {
    if (!fs.statSync(path.join(runtime, file)).isFile()) throw new Error('Incomplete Codex package: ' + file);
  }
  return { target, version: codexVersion, archive_sha256: digest, executables };
}
