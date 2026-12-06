import path from 'node:path';
import { bundleCodex } from './bundle-codex.mjs';
export { codexVersion } from './bundle-codex.mjs';

export function bundleWindowsCodex(root, folder) {
  return bundleCodex(root, path.join(folder, 'codex'), 'x86_64-pc-windows-msvc');
}
