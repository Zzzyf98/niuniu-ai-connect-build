// Build and package without an installer, development tools, or user configuration files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { bundleWindowsCodex, codexVersion } from './bundle-windows-codex.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const flags = process.argv.slice(2);
const packageOnly = flags.includes('--package-only');
const sign = flags.includes('--sign');
if (flags.some(arg => arg !== '--package-only' && arg !== '--sign')) {
  throw new Error('Usage: node scripts/build-windows-portable.mjs [--package-only] [--sign]');
}
if (sign && process.platform !== 'win32') throw new Error('Authenticode release signing requires Windows.');
const certificate = (process.env.NIUNIU_WINDOWS_CERT_THUMBPRINT || '').replace(/\s/g, '').toUpperCase();
if (sign && !/^[A-F0-9]{40}$/.test(certificate)) {
  throw new Error('Set NIUNIU_WINDOWS_CERT_THUMBPRINT to the 40-character thumbprint of your public code-signing certificate.');
}
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const target = 'x86_64-pc-windows-msvc';
function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} exited with ${result.status}`);
}
function findSignTool() {
  if (process.env.NIUNIU_SIGNTOOL_PATH) return path.resolve(process.env.NIUNIU_SIGNTOOL_PATH);
  const kitBin = path.join(process.env['ProgramFiles(x86)'] || process.env.ProgramFiles, 'Windows Kits', '10', 'bin');
  if (fs.existsSync(kitBin)) {
    const versions = fs.readdirSync(kitBin).filter(name => /^\d+(?:\.\d+){3}$/.test(name))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    // The x86 SDK tool also runs on a 32-bit or ARM64 build host.
    const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : 'x86';
    for (const version of versions) {
      for (const toolArch of new Set([arch, 'x86'])) {
        const candidate = path.join(kitBin, version, toolArch, 'signtool.exe');
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return 'signtool.exe'; // Also support the Windows SDK developer prompt.
}
const signtool = sign ? findSignTool() : null;
const timestampUrl = process.env.NIUNIU_WINDOWS_TIMESTAMP_URL || 'http://timestamp.digicert.com';
if (!packageOnly) {
  const args = [path.join(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', '--target', target, '--no-bundle'];
  if (process.platform !== 'win32') args.push('--runner', 'cargo-xwin');
  args.push('--', '--locked');
  run(process.execPath, args);
}

const executable = path.join(root, 'src-tauri/target', target, 'release/niuniu-ai-connect.exe');
const pe = fs.readFileSync(executable);
if (pe.length < 512 || pe.toString('ascii', 0, 2) !== 'MZ') throw new Error('Missing Windows PE executable');
if (!pe.includes(Buffer.from(version + '\0', 'utf16le'))) throw new Error('EXE version does not match package.json; rebuild first');
if (!pe.includes(Buffer.from('asInvoker'))) throw new Error('EXE must declare that administrator elevation is not required');
const header = pe.readUInt32LE(0x3c);
if (pe.readUInt32LE(header) !== 0x4550 || pe.readUInt16LE(header + 4) !== 0x8664) {
  throw new Error('The portable package requires a Windows x64 executable');
}
const optional = header + 24;
if (pe.readUInt16LE(optional) !== 0x20b || pe.readUInt16LE(optional + 68) !== 2) {
  throw new Error('Expected PE32+ with the Windows GUI subsystem');
}
const sections = header + 24 + pe.readUInt16LE(header + 20);
function rvaOffset(rva) {
  for (let i = 0; i < pe.readUInt16LE(header + 6); i++) {
    const section = sections + i * 40;
    const start = pe.readUInt32LE(section + 12);
    const size = Math.max(pe.readUInt32LE(section + 8), pe.readUInt32LE(section + 16));
    if (rva >= start && rva < start + size) return pe.readUInt32LE(section + 20) + rva - start;
  }
  throw new Error(`Invalid PE RVA ${rva}`);
}
const imports = [];
for (let offset = rvaOffset(pe.readUInt32LE(optional + 120)); pe.readUInt32LE(offset + 12); offset += 20) {
  const start = rvaOffset(pe.readUInt32LE(offset + 12));
  imports.push(pe.toString('ascii', start, pe.indexOf(0, start)));
}
const extraRuntime = imports.filter(name => /^(vcruntime|msvcp|concrt|ucrtbase|api-ms-win-crt|webview2loader)/i.test(name));
if (extraRuntime.length) throw new Error(`Portable EXE still requires unbundled runtime DLLs: ${extraRuntime.join(', ')}`);

const release = path.join(root, 'release');
fs.mkdirSync(release, { recursive: true });
const temporaryRoot = fs.realpathSync(os.tmpdir());
const stagePrefix = 'niuniu-ai-windows-package-';
const stage = fs.mkdtempSync(path.join(temporaryRoot, stagePrefix));
const folderName = 'Niuniu AI Connect';
const folder = path.join(stage, folderName);
const archiveName = `Niuniu-AI-Connect-${version}-Windows-x64-portable.zip`;
try {
  fs.mkdirSync(folder);
  const connectorName = 'Niuniu AI Connect.exe';
  const connector = path.join(folder, connectorName);
  fs.copyFileSync(executable, connector);
  if (sign) {
    const certStore = process.env.NIUNIU_WINDOWS_CERT_STORE || 'CurrentUser';
    if (!['CurrentUser', 'LocalMachine'].includes(certStore)) {
      throw new Error('NIUNIU_WINDOWS_CERT_STORE must be CurrentUser or LocalMachine.');
    }
    const storeArgs = certStore === 'LocalMachine' ? ['/sm', '/s', 'My'] : ['/s', 'My'];
    run(signtool, ['sign', ...storeArgs, '/sha1', certificate, '/fd', 'SHA256', '/tr', timestampUrl,
      '/td', 'SHA256', '/d', 'Niuniu AI Connect', connector]);
  }
  await bundleWindowsCodex(root, folder);
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(folder, 'LICENSE.txt'));
  fs.cpSync(path.join(root, 'licenses'), path.join(folder, 'licenses'), { recursive: true });
  fs.copyFileSync(path.join(root, 'UPSTREAM.md'), path.join(folder, 'UPSTREAM.md'));
  fs.copyFileSync(path.join(root, 'NIUNIU-VERIFICATION.md'), path.join(folder, 'NIUNIU-VERIFICATION.md'));
  const instructions = `牛牛 AI 连接器 ${version} · Windows 免安装版

适用：Windows 10 / 11，64 位 Intel / AMD 电脑。

使用方法
1. 先把整个压缩包解压到一个文件夹。
2. 双击「Niuniu AI Connect.exe」。无需管理员权限，无需安装 Node.js 或 Rust。
3. 用牛牛官网邮箱和密码登录，按提示完成两步验证。可勾选「保存密码」或「自动登录」。选择 GPT 渠道后可选「内置 Codex 终端」。Claude 渠道可选 Claude CLI 或 Claude Code Desktop，桌面版请打开本地 Code 标签页。获取并选择模型后导入。
4. 点击「打开 Codex 终端」，选择项目文件夹。终端使用随包的 OpenAI Codex CLI 和刚导入的模型。以后打开连接器可从右上角启动。
   使用外部桌面客户端时，完全退出客户端后再打开并新建会话。
5. 如需撤回，点右上角「恢复原配置」，选择客户端后点「恢复」。

如果无法打开
本应用使用 Microsoft Edge WebView2 Runtime。若提示缺少它，请从微软官网安装
Evergreen Standalone Installer 的 x64 版本，然后重新打开应用：
https://developer.microsoft.com/microsoft-edge/webview2/
安装 WebView2 只在系统缺少此组件时需要；连接器本身不需要安装。
${sign ? '连接器主程序含 Windows 发布者签名和可信时间戳。右键点击 EXE，选择「属性 → 数字签名」即可查看发布者。' : '当前版本尚未进行 Windows 发布者代码签名，系统可能提示未知发布者。'}

确认配置生效
检查窗口、模型列表和导入是否正常；重启目标客户端后发送一条测试消息，
再用「恢复原配置」检查能否回到导入前。仅看到“导入成功”不代表客户端已切换。

说明
内置 Codex CLI 与随包辅助程序保存在 codex 文件夹，请将它与连接器 EXE 放在一起。
Claude 客户端和 Codex 官方桌面应用仍需自行安装。WSL、远程开发环境使用各自的配置。
应用关闭后不会常驻。恢复记录保存在当前用户目录的 .niuniu-ai-connect 文件夹；
其中可能有原始认证信息，请不要上传或分享。删除 EXE 不会自动恢复配置。
保存密码使用当前 Windows 用户的加密密钥。开启自动登录后，下次打开会自动登录官网，两步验证仍按账号设置执行。退出账号会关闭自动登录。在登录页点击「清除本机保存的账号和密码」可删除记录。
获取模型时会复用这个账号在所选渠道的有效密钥。该渠道没有密钥时会自动创建，导入时会把密钥写入目标客户端的本地配置。
${process.platform === 'win32' ? '本包在 Windows 上构建。' : '本包由其他系统交叉编译。'}本定制版的验证范围见随包 NIUNIU-VERIFICATION.md。

牛牛 AI：https://api.niuniuai3.cn
管理渠道密钥：https://api.niuniuai3.cn/keys
使用说明：https://api.niuniuai3.cn/guide/
客服 QQ 2807694702（请勿发送密码、API Key 或完整配置备份）

开源来源与许可
本定制版基于 SuperGPT Connect 提供的 MIT 源码修改，保留 CC Switch 等第三方许可。
随包 OpenAI Codex CLI ${codexVersion} 来自 https://github.com/openai/codex ，使用 Apache-2.0 许可。
上游：https://github.com/superpilot69/supergpt-connect
上游固定提交：65c260eb1093341f44f9fbb2dc01fbb53cd72140
详见随包 LICENSE.txt、licenses/ 和 UPSTREAM.md。牛牛 AI 负责此定制版；
它不是 OpenAI、Anthropic 或上游作者发布的官方客户端。
`;
  // ASCII filenames also extract correctly in older Windows ZIP tools; contents are Chinese UTF-8.
  fs.writeFileSync(path.join(folder, 'README.txt'), '\ufeff' + instructions.replace(/\n/g, '\r\n'));
  const stagedArchive = path.join(stage, archiveName);
  if (process.platform === 'darwin') {
    run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', folder, stagedArchive]);
  } else if (process.platform === 'win32') {
    // Git Bash also ships a GNU tar.exe, which treats a drive letter as a remote
    // host and cannot create ZIPs. Use Windows' libarchive tar explicitly.
    const windowsTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    run(windowsTar, ['-a', '-cf', archiveName, folderName], stage);
    if (sign) {
      const checkDir = path.join(stage, 'verify');
      fs.mkdirSync(checkDir);
      run(windowsTar, ['-xf', stagedArchive, '-C', checkDir, `${folderName}/${connectorName}`], stage);
      // /tw returns a warning for a missing timestamp. run() rejects warnings as well as errors.
      run(signtool, ['verify', '/pa', '/all', '/tw', '/v', path.join(checkDir, folderName, connectorName)]);
    }
  } else {
    run('zip', ['-q', '-r', stagedArchive, folderName], stage);
  }
  fs.copyFileSync(stagedArchive, path.join(release, archiveName));
  const hashes = fs.readdirSync(release).filter(name => name.endsWith('.zip')).sort()
    .map(name => `${createHash('sha256').update(fs.readFileSync(path.join(release, name))).digest('hex')}  ${name}`);
  fs.writeFileSync(path.join(release, 'SHA256SUMS.txt'), hashes.join('\n') + '\n');
  console.log(`Windows x64 GUI verified; no external VC++ or WebView2Loader DLL required.`);
  console.log(`Packaged: ${path.join(release, archiveName)}`);
  console.log(`Size: ${(fs.statSync(path.join(release, archiveName)).size / 1024 / 1024).toFixed(2)} MiB`);
} finally {
  // Only remove the exact direct child that this process created in the resolved
  // temporary root. Never recurse through a renamed path, junction or symlink.
  const resolvedStage = fs.realpathSync(stage);
  const relativeStage = path.relative(temporaryRoot, resolvedStage);
  if (resolvedStage !== path.resolve(stage) ||
      fs.lstatSync(stage).isSymbolicLink() ||
      path.dirname(resolvedStage) !== temporaryRoot ||
      relativeStage.includes(path.sep) || !relativeStage.startsWith(stagePrefix)) {
    throw new Error('Package staging ownership changed; refusing recursive cleanup');
  }
  fs.rmSync(stage, { recursive: true, force: true });
}
