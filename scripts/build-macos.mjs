// Build only on a real Mac; package a verified .app without user configuration.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { bundleCodex, codexVersion } from './bundle-codex.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const config = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const { version } = packageInfo;
const productName = config.productName;
const minimumSystem = config.bundle.macOS.minimumSystemVersion;
const variants = {
  universal: { target: 'universal-apple-darwin', architectures: ['arm64', 'x86_64'], label: 'Apple Silicon / Intel 通用版' },
  arm64: { target: 'aarch64-apple-darwin', architectures: ['arm64'], label: 'Apple Silicon 版' },
  x64: { target: 'x86_64-apple-darwin', architectures: ['x86_64'], label: 'Intel 版' },
};
let variant = 'universal';
let packageOnly = false;
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--package-only') packageOnly = true;
  else if (process.argv[i] === '--target' && process.argv[i + 1] in variants) variant = process.argv[++i];
  else throw new Error('Usage: node scripts/build-macos.mjs [--target universal|arm64|x64] [--package-only]');
}
if (process.platform !== 'darwin') throw new Error('Build and verify the macOS package on a Mac with Xcode Command Line Tools.');
if (version !== config.version) throw new Error('package.json and Tauri versions must match');
if (typeof productName !== 'string' || path.basename(productName) !== productName) throw new Error('Unsafe product name');
const selected = variants[variant];
const environment = { ...process.env, MACOSX_DEPLOYMENT_TARGET: minimumSystem, APPLE_SIGNING_IDENTITY: '-' };
// This package promises local ad-hoc signing only. Do not inherit credentials
// that could initiate Developer ID signing or notarization on a developer's Mac.
for (const variable of ['APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_ID', 'APPLE_PASSWORD',
  'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH']) delete environment[variable];
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: environment, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} exited with ${result.status}\n${result.stderr || ''}`);
  return result.stdout;
}
function plist(app, key) {
  return run('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path.join(app, 'Contents/Info.plist')],
    { encoding: 'utf8', stdio: 'pipe' }).trim();
}
function versionValue(value) {
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(value)) throw new Error(`Invalid macOS version: ${value}`);
  const [major, minor, patch = 0] = value.split('.').map(Number);
  return major * 65536 + minor * 256 + patch;
}
function unpackVersion(value) {
  return `${value >>> 16}.${(value >>> 8) & 255}.${value & 255}`;
}
function inspectMachO(binary, minimum = minimumSystem) {
  const bytes = fs.readFileSync(binary);
  const cpuNames = new Map([[0x01000007, 'x86_64'], [0x0100000c, 'arm64']]);
  const slices = [];
  const magic = bytes.readUInt32BE(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    const count = bytes.readUInt32BE(4);
    const fat64 = magic === 0xcafebabf;
    const entrySize = fat64 ? 32 : 20;
    if (count < 1 || count > 2 || 8 + count * entrySize > bytes.length) throw new Error('Invalid universal Mach-O header');
    for (let i = 0; i < count; i++) {
      const entry = 8 + i * entrySize;
      const offset = fat64 ? Number(bytes.readBigUInt64BE(entry + 8)) : bytes.readUInt32BE(entry + 8);
      const size = fat64 ? Number(bytes.readBigUInt64BE(entry + 16)) : bytes.readUInt32BE(entry + 12);
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset + size > bytes.length || size < 32) {
        throw new Error('Invalid universal Mach-O slice');
      }
      slices.push({ offset, size, cpu: bytes.readUInt32BE(entry) });
    }
  } else {
    slices.push({ offset: 0, size: bytes.length, cpu: bytes.readUInt32LE(4) });
  }
  return slices.map(({ offset, size, cpu }) => {
    if (bytes.readUInt32LE(offset) !== 0xfeedfacf || bytes.readUInt32LE(offset + 4) !== cpu ||
        bytes.readUInt32LE(offset + 12) !== 2 || !cpuNames.has(cpu)) {
      throw new Error('Expected a 64-bit macOS GUI executable');
    }
    const commands = bytes.readUInt32LE(offset + 16);
    const commandEnd = offset + 32 + bytes.readUInt32LE(offset + 20);
    if (commandEnd > offset + size || commands > 10000) throw new Error('Invalid Mach-O commands');
    let position = offset + 32;
    let sliceMinimum;
    for (let index = 0; index < commands; index++) {
      if (position + 8 > commandEnd) throw new Error('Truncated Mach-O command');
      const command = bytes.readUInt32LE(position);
      const length = bytes.readUInt32LE(position + 4);
      if (length < 8 || position + length > commandEnd) throw new Error('Invalid Mach-O command size');
      if (command === 0x32) { // LC_BUILD_VERSION
        if (length < 24 || bytes.readUInt32LE(position + 8) !== 1) throw new Error('Expected macOS build platform');
        sliceMinimum = bytes.readUInt32LE(position + 12);
      } else if (command === 0x24) { // LC_VERSION_MIN_MACOSX
        if (length < 16) throw new Error('Truncated macOS minimum-version command');
        sliceMinimum = bytes.readUInt32LE(position + 8);
      }
      position += length;
    }
    if (position !== commandEnd || sliceMinimum === undefined || sliceMinimum > versionValue(minimum)) {
      throw new Error(`Executable minimum macOS does not support declared ${minimum}: ${path.basename(binary)}`);
    }
    return { architecture: cpuNames.get(cpu), minimum_macos: unpackVersion(sliceMinimum) };
  });
}
if (!packageOnly) {
  run(process.execPath, [path.join(root, 'node_modules/@tauri-apps/cli/tauri.js'),
    'build', '--target', selected.target, '--bundles', 'app', '--', '--locked']);
}
const source = path.join(root, 'src-tauri/target', selected.target, 'release/bundle/macos', `${productName}.app`);
if (plist(source, 'CFBundleShortVersionString') !== version ||
    plist(source, 'CFBundleIdentifier') !== config.identifier ||
    plist(source, 'CFBundleExecutable') !== 'niuniu-ai-connect' ||
    versionValue(plist(source, 'LSMinimumSystemVersion')) !== versionValue(minimumSystem)) {
  throw new Error('App identity, version, executable or minimum system does not match this project');
}
const binary = path.join(source, 'Contents/MacOS/niuniu-ai-connect');
const architectures = inspectMachO(binary);
const observed = architectures.map(item => item.architecture).sort();
if (JSON.stringify(observed) !== JSON.stringify([...selected.architectures].sort())) {
  throw new Error(`Expected ${selected.architectures.join(', ')} but found ${observed.join(', ')}`);
}
const release = path.join(root, 'release');
fs.mkdirSync(release, { recursive: true });
const temporaryRoot = fs.realpathSync(os.tmpdir());
const prefix = 'niuniu-ai-macos-package-';
const stage = fs.mkdtempSync(path.join(temporaryRoot, prefix));
try {
  const folder = path.join(stage, 'Niuniu AI Connect');
  fs.mkdirSync(folder);
  const app = path.join(folder, `${productName}.app`);
  run('/usr/bin/ditto', [source, app]);
  const resources = path.join(app, 'Contents/Resources');
  const codexRoot = path.join(resources, 'codex');
  fs.mkdirSync(codexRoot);
  const bundled = [];
  let nativeRuntime;
  for (const arch of selected.architectures) {
    const target = (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-apple-darwin';
    const runtime = path.join(codexRoot, target);
    const { executables, ...info } = await bundleCodex(root, runtime, target);
    const checked = {};
    for (const rel of [...executables, 'codex-resources/voice/bin/codex-voice-host']) {
      const binary = path.join(runtime, rel);
      fs.accessSync(binary, fs.constants.X_OK);
      const slices = inspectMachO(binary, rel.includes('/voice/') ? '14.0' : minimumSystem);
      if (slices.length !== 1 || slices[0].architecture !== arch) throw new Error('Wrong Codex architecture: ' + binary);
      checked[rel] = slices[0].minimum_macos;
    }
    if (arch === (process.arch === 'arm64' ? 'arm64' : 'x86_64')) nativeRuntime = runtime;
    bundled.push({ ...info, executable_minimum_macos: checked });
  }
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(app, 'Contents/Resources/LICENSE.txt'));
  // Licenses must stay with the app even when the user drags only the .app into Applications.
  fs.cpSync(path.join(root, 'licenses'), path.join(resources, 'licenses'), { recursive: true });
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(folder, 'LICENSE.txt'));
  fs.cpSync(path.join(root, 'licenses'), path.join(folder, 'licenses'), { recursive: true });
  fs.copyFileSync(path.join(root, 'UPSTREAM.md'), path.join(folder, 'UPSTREAM.md'));
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app]);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  const signature = spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', app],
    { encoding: 'utf8', env: environment });
  if (signature.status !== 0 || !/^Signature=adhoc$/m.test(signature.stderr)) {
    throw new Error('Expected the documented ad-hoc signature');
  }
  const evidence = {
    product: productName, version, target: selected.target, architectures, bundled_codex: bundled,
    host: { os: os.release(), architecture: process.arch },
    signature: 'ad-hoc', signature_verified: true, developer_id_signed: false, notarized: false,
    default_site: 'https://api.niuniuai3.cn', embedded_customer_keys: false,
    gui_runtime_verified_by_this_packager: false,
    functional_test_scope: 'See the separately provided test reports; architecture and signature checks do not verify live model calls.',
  };
  if (nativeRuntime) {
    const binary = path.join(nativeRuntime, 'bin/codex');
    const env = { ...environment, CODEX_MANAGED_PACKAGE_ROOT: nativeRuntime, PATH: path.join(nativeRuntime, 'codex-path') + ':' + environment.PATH };
    if (run(binary, ['--version'], { env, stdio: 'pipe', encoding: 'utf8' }).trim() !== 'codex-cli ' + codexVersion) {
      throw new Error('Bundled Codex version probe failed');
    }
    run('cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--no-default-features', '--locked', '--example', 'codex_fixture']);
    run('python3', ['scripts/verify-codex-runtime.py', '--codex', binary], { env });
    const runtimePath = path.join(root, 'test-results/codex-runtime/summary.json');
    const runtime = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
    if (runtime.passed === true && runtime.codex_version === 'codex-cli ' + codexVersion && typeof runtime.platform === 'string' && runtime.platform.startsWith('macOS-') &&
        Array.isArray(runtime.cases) && runtime.cases.length > 0 &&
        runtime.cases.every(test => test.passed === true && test.restore_exact === true) &&
        runtime.real_provider_calls === 0 && runtime.real_user_configuration_changed === false) {
      evidence.native_mock_gateway_test = {
        platform: runtime.platform, codex_version: runtime.codex_version, cases: runtime.cases.length,
        all_cases_passed: true,
        real_provider_calls: runtime.real_provider_calls,
        real_user_configuration_changed: runtime.real_user_configuration_changed,
      };
    } else throw new Error('Missing or inconsistent mock-gateway verification for the packaged executable');
  }
  fs.writeFileSync(path.join(folder, 'MACOS-VERIFICATION.json'), JSON.stringify(evidence, null, 2) + '\n');
  // Keep the source document truthfully pending until a native build succeeds.
  // The delivered package receives only evidence collected above, not that draft.
  const sourceVerification = fs.readFileSync(path.join(root, 'NIUNIU-VERIFICATION.md'), 'utf8');
  const pendingSection = /^## macOS (?:构建状态|本包打包验证记录)[^\n]*$/m.exec(sourceVerification);
  if (!pendingSection) throw new Error('Expected the source macOS pending-status section before generating package verification');
  const existingWindowsRecord = sourceVerification.slice(0, pendingSection.index).trimEnd();
  const mockTest = evidence.native_mock_gateway_test;
  const functionalEvidence = mockTest
    ? `已读取独立 macOS 模拟网关联调报告：平台 \`${mockTest.platform}\`，Codex \`${mockTest.codex_version}\`，${mockTest.cases} / ${mockTest.cases} 个场景通过，所有场景均验证精确恢复。报告声明未调用真实服务商、未修改日常用户配置。此报告不等于本发行应用的 GUI 启动验收。`
    : '本次打包未取得符合要求的 macOS 模拟网关联调通过报告，不声明客户端导入、推理或恢复的原生功能测试通过。';
  const macVerification = `## macOS 本包打包验证记录

本节由 macOS 打包脚本在应用身份、Mach-O 架构、最低系统要求及签名检查通过后生成。上面的 Windows 记录只适用于其固定 Windows ZIP，不能作为本 Mac 包的验证结果。

- 应用：\`${productName}.app\`，版本 \`${version}\`，应用标识 \`${config.identifier}\`。
- 构建目标：\`${selected.target}\`。
- 实际二进制架构：${architectures.map(item => `\`${item.architecture}\``).join('、')}。
- 声明最低系统：macOS \`${minimumSystem}\`；各切片记录的最低版本：${architectures.map(item => `\`${item.architecture}: ${item.minimum_macos}\``).join('、')}。二进制要求均未高于声明版本。
- 原生打包主机：Darwin \`${evidence.host.os}\`，\`${evidence.host.architecture}\`。
- ad-hoc 签名及 \`codesign --verify --deep --strict\` 完整性检查通过；未进行 Apple Developer ID 签名，未公证。

### 功能验证范围

${functionalEvidence}

此打包脚本没有启动发行应用的 GUI，GUI 操作尚未在本次打包流程中验证。打包步骤没有向真实模型服务商发送推理请求，也没有在用户日常客户端导入配置。不能将包结构或签名检查理解为实际牛牛 AI 渠道调用、图片、工具或联网搜索验证。

具体机器可读证据见同包 \`MACOS-VERIFICATION.json\`。发布时应使用与 ZIP 一起生成的 SHA-256 校验值；校验和不是发布者签名或系统认证。
`;
  fs.writeFileSync(path.join(folder, 'NIUNIU-VERIFICATION.md'), existingWindowsRecord + '\n\n' + macVerification, 'utf8');
  fs.writeFileSync(path.join(folder, 'README.txt'), `牛牛 AI 连接器 ${version} · macOS ${selected.label}

适用：macOS ${minimumSystem} 或更新版本，${selected.label}。
解压后打开「${productName}.app」，也可拖入「应用程序」文件夹。
使用牛牛官网邮箱和密码登录：https://api.niuniuai3.cn
选择渠道 → 选择客户端 → 获取并勾选模型 → 检查后导入。
内置 Codex 终端：点击「打开 Codex 终端」，选择项目文件夹。无需另装 Node.js 或 Codex。
使用外部客户端时，请完全退出目标客户端，再重新打开并新建会话。
随包 Codex CLI ${codexVersion}；可选语音组件要求 macOS 14 或更高版本。
如需撤回，点右上角「恢复原配置」。删除本工具不会自动撤回客户端配置。

更新方式
先退出旧版本连接器，再用新版本 .app 替换旧版本；不删除 .niuniu-ai-connect 恢复记录。
要更新已写入的模型配置，请重新获取模型并导入，再完全退出并重启目标客户端。
已有客户端配置和上游服务能力仍须在新会话中确认。

签名与验证
此包在 Mac 上构建，并核对架构、版本、最低系统要求及 ad-hoc 签名完整性。
尚未进行 Apple Developer ID 签名或公证；macOS 可能阻止来自互联网的未公证应用。
请保留系统安全保护。如无法打开，请向牛牛 AI 客服提供提示原文。
MACOS-VERIFICATION.json 记录本包检查结果；功能测试范围见随包验证记录。
SHA-256 用于核对下载完整性，不等于发布者签名或公证。

数据与支持
登录会话只保存在连接器内存中。勾选「保存密码」或「自动登录」时，密码保存在当前用户的 macOS 钥匙串，自动登录仍需通过账号的两步验证。退出会关闭自动登录，在登录页可清除保存的密码。
获取模型时会复用所选渠道的有效密钥。该渠道没有密钥时会自动创建，导入时会写入目标客户端的本机认证文件。
恢复记录保存在用户目录 .niuniu-ai-connect，可能包含凭据，请勿分享。
客户网站：https://api.niuniuai3.cn
密钥页：https://api.niuniuai3.cn/keys
使用说明：https://api.niuniuai3.cn/guide/
客服 QQ：2807694702（勿发送密码、API Key 或完整配置备份）

开源来源
本定制版基于 SuperGPT Connect 65c260eb1093341f44f9fbb2dc01fbb53cd72140，保留 MIT 许可。
上游：https://github.com/superpilot69/supergpt-connect
详见 LICENSE.txt、licenses/ 和 UPSTREAM.md。本工具不是 OpenAI 或 Anthropic 的官方客户端。
`);
  const name = `Niuniu-AI-Connect-${version}-macOS-${variant}.zip`;
  const archive = path.join(stage, name);
  run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', folder, archive]);
  fs.copyFileSync(archive, path.join(release, name));
  const hash = createHash('sha256').update(fs.readFileSync(path.join(release, name))).digest('hex');
  // A macOS run must not overwrite an already published Windows checksum manifest.
  fs.writeFileSync(path.join(release, `SHA256SUMS-macOS-${variant}.txt`), `${hash}  ${name}\n`);
  fs.writeFileSync(path.join(release, `MACOS-VERIFICATION-${variant}.json`), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ packaged: path.join(release, name), sha256: hash, ...evidence }, null, 2));
} finally {
  const resolvedStage = fs.realpathSync(stage);
  if (resolvedStage !== path.resolve(stage) || fs.lstatSync(stage).isSymbolicLink() ||
      path.dirname(resolvedStage) !== temporaryRoot || !path.basename(resolvedStage).startsWith(prefix)) {
    throw new Error('Package staging ownership changed; refusing recursive cleanup');
  }
  fs.rmSync(stage, { recursive: true, force: true });
}
