"""Exercise the final ZIP on a disposable native Mac; do not log in or import configuration."""
import hashlib
import json
import os
import pathlib
import platform
import plistlib
import subprocess
import sys
import tempfile
import time


def main(release, variant):
    if sys.platform != "darwin":
        raise RuntimeError("Native Mac required")
    release = pathlib.Path(release).resolve()
    checksum, filename = (release / f"SHA256SUMS-macOS-{variant}.txt").read_text().strip().split("  ")
    if pathlib.Path(filename).name != filename:
        raise ValueError("Unexpected archive name")
    archive = release / filename
    digest = hashlib.sha256()
    with archive.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    assert digest.hexdigest() == checksum
    with tempfile.TemporaryDirectory(prefix="niuniu-package-smoke-") as tmp:
        base = pathlib.Path(tmp)
        subprocess.run(["/usr/bin/ditto", "-x", "-k", archive, base], check=True)
        folder = base / "Niuniu AI Connect"
        evidence = json.loads((folder / "MACOS-VERIFICATION.json").read_bytes())
        app = folder / (evidence["product"] + ".app")
        info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        assert info["CFBundleIdentifier"] == "cn.niuniuai3.connect" and info["CFBundleShortVersionString"] == evidence["version"]
        assert filename == f'Niuniu-AI-Connect-{evidence["version"]}-macOS-{variant}.zip'
        program = app / "Contents/MacOS" / info["CFBundleExecutable"]
        subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", app], check=True)
        arch = platform.machine()
        target = {"arm64": "aarch64", "x86_64": "x86_64"}[arch] + "-apple-darwin"
        runtime = app / "Contents/Resources/codex" / target
        env = os.environ.copy()
        for key in ("GITHUB_TOKEN", "GH_TOKEN", "OPENAI_API_KEY", "OPENAI_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"):
            env.pop(key, None)
        home = base / "smoke-home"
        home.mkdir()
        env.update(HOME=str(home), CODEX_HOME=str(home / ".codex"), CLAUDE_CONFIG_DIR=str(home / ".claude"),
                   CODEX_MANAGED_PACKAGE_ROOT=str(runtime), PATH=str(runtime / "codex-path") + ":" + env["PATH"])
        def output(args):
            return subprocess.check_output(args, env=env, cwd=home, text=True, timeout=30).strip()
        architectures = sorted(output(["/usr/bin/lipo", "-archs", program]).split())
        assert architectures == {"arm64": ["arm64"], "x64": ["x86_64"], "universal": ["arm64", "x86_64"]}[variant]
        manifest = json.loads((runtime / "codex-package.json").read_bytes())
        assert manifest["target"] == target and manifest["entrypoint"] == "bin/codex"
        version = output([runtime / "bin/codex", "--version"])
        assert version == "codex-cli " + manifest["version"]
        assert "ripgrep" in output([runtime / "codex-path/rg", "--version"])
        child = subprocess.Popen([program], cwd=home, env=env)
        try:
            time.sleep(5)
            assert child.poll() is None, f"App exited at startup: {child.returncode}"
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=5)
        for rel in (".codex/config.toml", ".codex/auth.json", ".claude/settings.json"):
            assert not (home / rel).exists(), f"Startup wrote {rel}"
    report = {"package": filename, "sha256": checksum, "host_arch": arch, "macos": platform.mac_ver()[0],
              "app_architectures": architectures, "codex_version": version, "signature_verified": True,
              "process_startup_seconds": 5, "gui_interaction_tested": False, "passed": True}
    (release / f"MACOS-SMOKE-{arch}.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main(*sys.argv[1:])
