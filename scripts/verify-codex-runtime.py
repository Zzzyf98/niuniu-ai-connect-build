"""Exercise real Codex against Connect's production importer on macOS/Windows.

No real credentials, paid requests, or writes to the user's client configuration.
Usage: cargo build --manifest-path src-tauri/Cargo.toml --no-default-features --example codex_fixture
       python scripts/verify-codex-runtime.py --download-codex
"""
import argparse
import base64
from contextlib import contextmanager
import gzip
import hashlib
import json
import os
from pathlib import Path
import platform
import queue
import shutil
import stat
import subprocess
import tarfile
import tempfile
import threading
import time
import urllib.request
from urllib.parse import parse_qs, urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
VERSION = "0.162.0"
FAKE_KEY = "sk-connect-fixture-only"
IMAGE_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC"
PROFILES = json.loads((ROOT / "src-tauri/src/resources/codex_model_profiles.json").read_text())


@contextmanager
def isolated_runtime_directory():
    """Own one temporary direct child and retry transient Windows handle release."""
    temporary_root = Path(tempfile.gettempdir()).resolve(strict=True)
    prefix = "connect-runtime-"
    temporary = Path(tempfile.mkdtemp(prefix=prefix, dir=temporary_root))
    identity = temporary.stat()

    def assert_owned_tree():
        resolved = temporary.resolve(strict=True)
        if (resolved != temporary or resolved.parent != temporary_root
                or not resolved.name.startswith(prefix) or resolved.name == prefix):
            raise RuntimeError("Runtime test directory ownership changed; refusing cleanup")
        current = temporary.lstat()
        if (current.st_dev, current.st_ino) != (identity.st_dev, identity.st_ino):
            raise RuntimeError("Runtime test directory was replaced; refusing cleanup")
        # Do not traverse a symlink, junction, or other Windows reparse point.
        for directory, names, files in os.walk(temporary, followlinks=False):
            for entry in [Path(directory), *(Path(directory) / name for name in names + files)]:
                metadata = entry.lstat()
                if (stat.S_ISLNK(metadata.st_mode)
                        or getattr(metadata, "st_file_attributes", 0)
                        & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)):
                    raise RuntimeError("Runtime test directory contains a link; refusing cleanup")
                # Git marks its Windows pack files read-only. Clear that attribute
                # only on regular files exclusively owned by this test directory.
                if (os.name == "nt" and stat.S_ISREG(metadata.st_mode) and metadata.st_nlink == 1
                        and metadata.st_file_attributes & stat.FILE_ATTRIBUTE_READONLY):
                    entry.chmod(metadata.st_mode | stat.S_IWRITE)

    try:
        yield temporary
    finally:
        for attempt in range(10):
            if not temporary.exists() and not temporary.is_symlink():
                break
            assert_owned_tree()
            try:
                shutil.rmtree(temporary)
                break
            except PermissionError:
                if attempt == 9:
                    raise
                # Antivirus and process teardown can briefly retain Windows handles.
                # Never ignore a persistent error or terminate an unrelated process.
                time.sleep(0.5)


def download_codex(directory):
    system, machine = platform.system(), platform.machine().lower()
    if system == "Windows":
        name = "codex-x86_64-pc-windows-msvc.exe"
    elif system == "Darwin":
        arch = "aarch64" if machine in ("arm64", "aarch64") else "x86_64"
        name = f"codex-{arch}-apple-darwin.tar.gz"
    else:
        raise RuntimeError("Use --codex PATH outside macOS and Windows")
    headers = {"User-Agent": "Niuniu-AI-Connect-verification"}
    if token := os.environ.get("GITHUB_TOKEN"):
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(
        f"https://api.github.com/repos/openai/codex/releases/tags/rust-v{VERSION}",
        headers=headers,
    )
    with urllib.request.urlopen(req, timeout=30) as response:
        release = json.load(response)
    asset = next(a for a in release["assets"] if a["name"] == name)
    assert asset["browser_download_url"].startswith("https://github.com/openai/codex/releases/download/")
    archive = directory / name
    urllib.request.urlretrieve(asset["browser_download_url"], archive)
    assert "sha256:" + hashlib.sha256(archive.read_bytes()).hexdigest() == asset["digest"]
    if system == "Windows":
        return archive
    with tarfile.open(archive) as bundle:
        member = next(m for m in bundle.getmembers() if m.isfile() and Path(m.name).name == name.removesuffix(".tar.gz"))
        binary = directory / "codex"
        with bundle.extractfile(member) as source, binary.open("wb") as destination:
            shutil.copyfileobj(source, destination)
    binary.chmod(0o700)
    return binary


class Gateway(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/v1/sub2api/connect":
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        assert url.path == "/v1/models", self.path
        assert self.headers.get("Authorization") == "Bearer " + FAKE_KEY
        self.server.model_requests.append(self.path)
        if url.query:
            assert parse_qs(url.query) == {"client_version": [VERSION]}, self.path
        payload = self.server.payload if url.query else self.server.plain_payload
        body = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        assert self.path == "/v1/responses", self.path
        assert self.headers.get("Authorization") == "Bearer " + FAKE_KEY
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if self.headers.get("Content-Encoding") == "gzip":
            body = gzip.decompress(body)
        data = json.loads(body)
        images = [part.get("image_url") for item in data.get("input", [])
                  if isinstance(item.get("content"), list) for part in item["content"]
                  if part.get("type") == "input_image"]
        normal = "CTX_FIXTURE_" in json.dumps(data.get("input", [])[-1:])
        tokens = self.server.usage if normal else 100
        self.server.requests.append({"model": data.get("model"), "reasoning": data.get("reasoning"),
                                     "normal_turn": normal, "reported_input_tokens": tokens,
                                     "image_urls": images, "tool_types": [t.get("type") for t in data.get("tools", [])]})
        message = {"id": "msg_fixture", "type": "message", "status": "completed", "role": "assistant",
                   "content": [{"type": "output_text", "text": "OK", "annotations": []}]}
        response = {"id": "resp_" + str(len(self.server.requests)), "object": "response", "model": data["model"],
                    "status": "completed", "output": [message],
                    "usage": {"input_tokens": tokens, "output_tokens": 1, "total_tokens": tokens + 1}}
        stream = [
            {"type": "response.created", "response": {**response, "status": "in_progress", "output": []}},
            {"type": "response.output_item.added", "output_index": 0, "item": {**message, "status": "in_progress", "content": []}},
            {"type": "response.output_text.delta", "item_id": "msg_fixture", "output_index": 0, "content_index": 0, "delta": "OK"},
            {"type": "response.output_item.done", "output_index": 0, "item": message},
            {"type": "response.completed", "response": response},
        ]
        encoded = "".join("event: " + e["type"] + "\ndata: " + json.dumps(e) + "\n\n" for e in stream).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


class Codex:
    def __init__(self, executable, home):
        env = os.environ.copy()
        for key in ("OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_PROFILE"):
            env.pop(key, None)
        env["CODEX_HOME"] = str(home / ".codex")
        env["OPENAI_API_KEY"] = "stale-inherited-key-must-not-be-sent"
        # Catalog/config fixtures do not need the external plugin marketplace.
        self.process = subprocess.Popen([str(executable), "-c", "features.plugins=false", "app-server", "--stdio"], cwd=home, env=env,
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        text=True, encoding="utf-8", errors="replace")
        self.events, self.errors, self.incoming, self.sequence = [], [], queue.Queue(), 0
        def output():
            for line in self.process.stdout:
                try:
                    self.incoming.put(json.loads(line))
                except json.JSONDecodeError:
                    pass
        def errors():
            self.errors.extend(self.process.stderr)
        self.reader_threads = [threading.Thread(target=output, daemon=True),
                               threading.Thread(target=errors, daemon=True)]
        for reader in self.reader_threads:
            reader.start()
        try:
            self.initialized = self.rpc("initialize", {"clientInfo": {"name": "connect_regression", "version": "1"},
                                                      "capabilities": {"experimentalApi": True}})
            self.send({"method": "initialized"})
        except BaseException:
            self.close()
            raise

    def send(self, message):
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()

    def receive(self, predicate):
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            try:
                message = self.incoming.get(timeout=max(.1, deadline - time.monotonic()))
            except queue.Empty:
                raise RuntimeError("Codex timed out: " + "".join(self.errors[-8:]))
            self.events.append(message)
            if predicate(message):
                return message
        raise TimeoutError("Codex response timed out")

    def rpc(self, method, params):
        self.sequence += 1
        self.send({"id": self.sequence, "method": method, "params": params})
        reply = self.receive(lambda m: m.get("id") == self.sequence)
        assert "error" not in reply, reply
        return reply["result"]

    def start(self, home, model):
        reply = self.rpc("thread/start", {"cwd": str(home), "model": model, "approvalPolicy": "never",
                                          "sandbox": "read-only", "ephemeral": True})
        self.last_start = reply
        return reply["thread"]["id"]

    def turn(self, thread, model, effort=None, image=None):
        params = {"threadId": thread, "model": model,
                  "input": [{"type": "text", "text": "CTX_FIXTURE_: Reply OK without tools."}]}
        if image:
            params["input"].append(image)
        if effort is not None:
            params["effort"] = effort
        self.rpc("turn/start", params)
        reply = self.receive(lambda m: m.get("method") == "turn/completed" and m["params"]["threadId"] == thread)
        assert reply["params"]["turn"]["status"] == "completed", reply
        usage = [m["params"]["tokenUsage"] for m in self.events
                 if m.get("method") == "thread/tokenUsage/updated" and m["params"]["threadId"] == thread]
        assert usage, "Missing actual context-window report"
        return usage[-1]["modelContextWindow"]

    def close(self):
        # EOF lets app-server shut down its helpers before releasing their
        # inherited stdout/stderr handles on Windows.
        if self.process.stdin and not self.process.stdin.closed:
            try:
                self.process.stdin.close()
            except BrokenPipeError:
                pass
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        # Wait for EOF before closing streams so another thread never owns a
        # TextIO lock during close(). All waits are bounded to avoid deadlock.
        for reader in self.reader_threads:
            reader.join(timeout=5)
        if any(reader.is_alive() for reader in self.reader_threads):
            raise RuntimeError("Owned Codex output readers did not stop after process exit")
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            if stream is not None and not stream.closed:
                try:
                    stream.close()
                except BrokenPipeError:
                    # The owned child has already exited; stdin cannot be flushed.
                    pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--codex", type=Path)
    parser.add_argument("--download-codex", action="store_true")
    parser.add_argument("--output", type=Path, default=ROOT / "test-results/codex-runtime")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    fixture = ROOT / "src-tauri/target/debug/examples" / ("codex_fixture.exe" if os.name == "nt" else "codex_fixture")
    assert fixture.is_file(), "Build the codex_fixture example first"
    report = {"platform": platform.platform(), "real_provider_calls": 0, "real_user_configuration_changed": False, "cases": []}
    with isolated_runtime_directory() as temp:
        binary = args.codex.resolve() if args.codex else download_codex(temp)
        report["codex_version"] = subprocess.check_output([str(binary), "--version"], text=True).strip()
        model_owned_efforts = report["codex_version"] in {"codex-cli 0.162.0", "codex-cli 0.174.0"}
        gateway = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
        gateway.requests, gateway.usage = [], 100
        gateway_thread = threading.Thread(target=gateway.serve_forever, daemon=True)
        gateway_thread.start()
        endpoint = "http://127.0.0.1:" + str(gateway.server_port)

        def run_case(label, payload, models, config="", usage=None, all_efforts=False, legacy=False, repair=False,
                     vision=False, legacy_vision=False, no_login=False, oauth=False, search=None, selected_effort=None):
            home = temp / (label + " 中文 User")
            home.mkdir()
            (home / ".connect-runtime-fixture").touch()
            (home / ".codex").mkdir()
            baseline = ("# Original user configuration\r\n" + config).encode()
            original_auth = b'{\r\n  "OPENAI_API_KEY": "original-fake-key"\r\n}\r\n'
            (home / ".codex/config.toml").write_bytes(baseline)
            if oauth:
                original_auth = b'{"auth_mode":"chatgpt","tokens":{"access_token":"fake-access","refresh_token":"fake-refresh","id_token":"fake-id","account_id":"fake-account"}}'
            if not no_login:
                (home / ".codex/auth.json").write_bytes(original_auth)
            spec = {"home": str(home), "root": endpoint, "client": "codex-desktop" if len(report["cases"]) % 2 == 0 else "codex",
                    "selectedModels": models, "defaultModel": models[0]}
            if selected_effort:
                spec["options"] = {"reasoningEffort": selected_effort, "webSearch": "live"}
            request = temp / (label + ".json")
            def apply(restore=False):
                request.write_text(json.dumps({**spec, "restore": restore}), encoding="utf-8")
                result = subprocess.run([str(fixture), str(request)], capture_output=True, text=True, encoding="utf-8")
                assert result.returncode == 0, result.stderr
                return json.loads(result.stdout)
            gateway.payload, gateway.requests, gateway.usage = payload, [], 100
            gateway.model_requests = []
            gateway.plain_payload = {"data": [{"id": model} for model in models]} if vision else payload
            apply()
            if no_login:
                assert not (home / ".codex/auth.json").exists()
            else:
                assert (home / ".codex/auth.json").read_bytes() == original_auth, "Official credentials were changed"
            catalog_path = home / ".codex/niuniu-models.json"
            if legacy_vision:
                old = json.loads(catalog_path.read_text())
                old["models"][0]["input_modalities"] = ["text"]
                catalog_path.write_text(json.dumps(old))
                apply()
            if legacy:
                old = json.loads(catalog_path.read_text())
                old.pop("_niuniu_ai_connect", None)
                for row in old["models"]:
                    row.update(context_window=32768, max_context_window=32768)
                catalog_path.write_text(json.dumps(old))
                apply()
            if repair:
                edited = json.loads(catalog_path.read_text())
                edited["models"][0]["context_window"] = 500000
                edited["models"][0]["auto_compact_token_limit"] = 440000
                catalog_path.write_text(json.dumps(edited))
                gateway.payload = {"data": [{"id": models[0], "effective_context_window_percent": 90}]}
                apply()
            assert not apply()["changed"], "Reimport must be stable"
            catalog = json.loads(catalog_path.read_text())
            if legacy:
                assert catalog["models"][0]["max_context_window"] == 872000
            if repair:
                assert catalog["models"][0]["context_window"] == 500000
                assert catalog["models"][0]["effective_context_window_percent"] == 90
            client = Codex(binary, home)
            case = {"name": label, "client": spec["client"], "models": [], "passed": False}
            report["cases"].append(case)
            try:
                listed = client.rpc("model/list", {"includeHidden": True, "limit": 100})["data"]
                assert {m["model"] for m in listed} == set(models)
                for row in catalog["models"]:
                    model = row["slug"]
                    picked = next(m for m in listed if m["model"] == model)
                    assert picked["inputModalities"] == row["input_modalities"], (model, picked)
                    efforts = [v["effort"] for v in row["supported_reasoning_levels"]]
                    assert [v["reasoningEffort"] for v in picked["supportedReasoningEfforts"]] == efforts
                    default = row["default_reasoning_level"]
                    if default is not None:
                        assert picked["defaultReasoningEffort"] == default
                    window = row["context_window"] or row["max_context_window"]
                    if "model_context_window = 500000" in config:
                        window = min(500000, row["max_context_window"] or 500000)
                    expected = window * row["effective_context_window_percent"] // 100
                    levels = [None] if selected_effort else (efforts if all_efforts and efforts else [default])
                    observed = []
                    for effort in levels:
                        thread = client.start(home, model)
                        if selected_effort:
                            assert client.last_start["reasoningEffort"] == selected_effort
                        if 'model_reasoning_effort = "ultra"' in config:
                            assert client.last_start["reasoningEffort"] == ("ultra" if "ultra" in efforts else None)
                        before = len(gateway.requests)
                        actual = client.turn(thread, model, effort)
                        assert actual == expected, (model, actual, expected)
                        sent = gateway.requests[before:]
                        assert len(sent) == 1 and sent[0]["model"] == model, sent
                        if search is not None:
                            assert any(t.startswith("web_search") for t in sent[0]["tool_types"]) == search, sent
                        if row["supports_reasoning_summaries"]:
                            # Both verified releases treat Ultra as a local mode, resolving its ordinary
                            # request to the model's multi-agent effort (or Max). This is the
                            # official protocol's resolve_reasoning_effort, not a lost selection.
                            expected_effort = selected_effort or effort
                            if effort == "ultra":
                                mapped = row.get("multi_agent_reasoning_effort") if model_owned_efforts else None
                                expected_effort = mapped or (
                                    "max" if "max" in efforts else next(e for e in reversed(efforts) if e != "ultra"))
                            if isinstance(expected_effort, str) and expected_effort.isdecimal() and model_owned_efforts:
                                expected_effort = int(expected_effort)
                            assert sent[0]["reasoning"]["effort"] == expected_effort, (model, effort, sent)
                        else:
                            assert not sent[0]["reasoning"], sent
                        observed.append(effort)
                    case["models"].append({"id": model, "effective_context": expected, "efforts_sent": observed,
                                           "input_modalities": picked["inputModalities"]})
                if vision:
                    assert catalog["models"][0]["input_modalities"] == ["text", "image"]
                    assert catalog["models"][1]["input_modalities"] == ["text"]
                    assert all("?client_version=" in path for path in gateway.model_requests)
                    image_path = home / "图片 fixture.png"
                    image_path.write_bytes(base64.b64decode(IMAGE_URL.split(",", 1)[1]))
                    for image in [{"type": "image", "url": IMAGE_URL},
                                  {"type": "localImage", "path": str(image_path)}]:
                        thread = client.start(home, models[0])
                        before = len(gateway.requests)
                        client.turn(thread, models[0], image=image)
                        sent = gateway.requests[before:]
                        assert len(sent) == 1 and len(sent[0]["image_urls"]) == 1, sent
                        assert sent[0]["image_urls"][0].startswith("data:image/png;base64,"), sent
                    case["image_attachment_types_sent"] = ["image", "localImage"]
                if usage is not None:
                    model = models[0]
                    thread = client.start(home, model)
                    gateway.usage = usage
                    client.turn(thread, model, "low")
                    gateway.usage = 100
                    before_events = len(client.events)
                    client.turn(thread, model, "low")
                    compact = [m for m in client.events[before_events:] if m.get("method") == "item/started"
                               and m.get("params", {}).get("item", {}).get("type") == "contextCompaction"]
                    assert len(compact) == (1 if usage > 450000 else 0), (usage, len(compact))
                    case.update(reported_usage=usage, compaction_events=len(compact))
                case["passed"] = True
            finally:
                client.close()
                (args.output / (label + "-events.json")).write_text(json.dumps(client.events, indent=2), encoding="utf-8")
                (args.output / (label + "-stderr.log")).write_text("".join(client.errors), encoding="utf-8")
                case["requests"] = gateway.requests
                case["model_discovery_paths"] = gateway.model_requests
            apply(restore=True)
            assert (home / ".codex/config.toml").read_bytes() == baseline
            if no_login:
                assert not (home / ".codex/auth.json").exists()
            else:
                assert (home / ".codex/auth.json").read_bytes() == original_auth
            assert not catalog_path.exists()
            case["restore_exact"] = True
            print("PASS", label, flush=True)

        try:
            all_models = list(PROFILES)
            run_case("known-data", {"data": [{"id": model} for model in all_models]}, all_models, all_efforts=True)
            run_case("native-models", {"models": [{"slug": "gpt-6.1-sol"}]}, ["gpt-6.1-sol"], all_efforts=True)
            config = 'model_context_window = 500000\r\nmodel_auto_compact_token_limit = 450000\r\nmodel_reasoning_effort = "ultra"\r\n'
            for label, tokens in [("legacy-upgrade", 40000), ("below-threshold", 449000), ("above-threshold", 451000)]:
                run_case(label, {"data": [{"id": "gpt-6.1-sol"}]}, ["gpt-6.1-sol"], config,
                         usage=tokens, legacy=label == "legacy-upgrade")
            run_case("partial-metadata-repair", {"data": [{"id": "gpt-6.1-sol"}]}, ["gpt-6.1-sol"], repair=True)
            run_case("gateway-limits", {"data": [{"id": "gpt-6.1-sol", "context_window": 65536,
                                                   "supported_reasoning_levels": [{"effort": "high"}]}]}, ["gpt-6.1-sol"], config)
            run_case("gateway-no-reasoning", {"data": [{"id": "gpt-6.1-sol", "context_window": 65536,
                                                         "supported_reasoning_levels": []}]}, ["gpt-6.1-sol"], config)
            run_case("gateway-alias", {"data": [{"id": "custom-model", "context_window": 131072,
                                                  "supported_reasoning_levels": [{"effort": "low"}, {"effort": "high"}],
                                                  "default_reasoning_level": "high"}]}, ["custom-model"], all_efforts=True)
            run_case("gateway-numeric-efforts", {"data": [{"id": "numeric-model", "context_window": 131072,
                    "supported_reasoning_levels": [{"effort": 1024}, {"effort": 4096}],
                    "default_reasoning_level": 4096}]}, ["numeric-model"], all_efforts=True)
            vision_models = {"models": [
                {"slug": "gpt-5.6-sol", "input_modalities": ["text", "image"], "context_window": 272000},
                {"slug": "text-only-alias", "input_modalities": ["text"], "context_window": 65536},
            ]}
            run_case("vision-first-import", vision_models, ["gpt-5.6-sol", "text-only-alias"], vision=True)
            run_case("vision-013-upgrade", vision_models, ["gpt-5.6-sol", "text-only-alias"],
                     vision=True, legacy_vision=True)
            simple = {"data": [{"id": "gpt-6.1-sol"}]}
            run_case("selected-effort-live-search", {"models": [{"slug": "gpt-6.2-astra", "context_window": 272000,
                     "supported_reasoning_levels": [{"effort": e} for e in ("low", "medium", "high", "xhigh", "max", "ultra")],
                     "default_reasoning_level": "low"}]}, ["gpt-6.2-astra"], selected_effort="max", search=True)
            run_case("route-key-without-login", simple, ["gpt-6.1-sol"], no_login=True, search=True)
            run_case("explicit-disabled-search", simple, ["gpt-6.1-sol"], 'web_search = "disabled"\n', search=False)
            run_case("route-key-preserves-oauth", simple, ["gpt-6.1-sol"], oauth=True)
            run_case("reserved-provider-repair", simple, ["gpt-6.1-sol"], '[model_providers.openai]\nbase_url = "https://stale.example"\n')
            run_case("preserve-web-search", simple, ["gpt-6.1-sol"], 'web_search = "live"\n', search=True)
            report["passed"] = True
        finally:
            gateway.shutdown()
            gateway.server_close()
            gateway_thread.join(timeout=5)
            if gateway_thread.is_alive():
                raise RuntimeError("Owned mock gateway did not stop")
            (args.output / "summary.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"passed": True, "cases": len(report["cases"]), "codex": report["codex_version"]}))


if __name__ == "__main__":
    main()
