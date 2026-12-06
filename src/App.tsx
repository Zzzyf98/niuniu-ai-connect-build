import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleAlert,
  Boxes,
  Info,
  Layers3,
  LoaderCircle,
  Monitor,
  Moon,
  RotateCcw,
  Search,
  ShieldCheck,
  Sun,
  Terminal,
  UserRound,
  X,
} from "lucide-react";
import {
  discoverModels,
  importConfig,
  loginAccount,
  autoLoginAccount,
  forgetSavedLogin,
  readLoginInfo,
  logoutAccount,
  readAccount,
  readChannels,
  verifyAccount,
  nativeAvailable,
  openCodexTerminal,
  readStatus,
  type AccountUser,
  type Channel,
  type Client,
  type DiscoveryResult,
  type ImportResult,
  type Status,
  type LoginResult,
  type LoginInfo,
} from "./native";
import {
  EMPTY_SELECTION,
  MAX_MODELS,
  selectModels,
  type ModelSelection,
} from "./selection";
import AccountForm from "./AccountForm";
import Channels from "./Channels";
import RestorePanel from "./RestorePanel";
import SetupOptionsPanel from "./SetupOptionsPanel";
import { DEFAULT_OPTIONS, selectedOptions } from "./setup-options";
import { version } from "../package.json";
import { clients, families, clientFamily, modelSelectable } from "./clients";

import { previewConfig, type SetupPreview, type ToolSearchMode } from "./native";

const steps = [
  { title: "官网账号", icon: UserRound },
  { title: "渠道", icon: Layers3 },
  { title: "客户端", icon: Monitor },
  { title: "模型", icon: Boxes },
];
const NO_LOGIN_INFO: LoginInfo = { supported: false, email: null, autoLogin: false };
async function initialLogin() {
  const user = await readAccount();
  const saved = await readLoginInfo();
  const result = !user && saved.autoLogin ? await autoLoginAccount() : null;
  return { user, saved, result };
}
function BrandIcon({ className = "" }: { className?: string }) {
  return (
    <img
      className={`brand-icon ${className}`}
      src="/niuniu.svg"
      alt=""
      draggable={false}
    />
  );
}
function ClientIcon({ client, size = 24 }: { client: Client; size?: number }) {
  return clientFamily(client) === "codex" ? (
    <Terminal size={size} strokeWidth={1.6} />
  ) : (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      {[0, 30, 60, 90, 120, 150].map((angle) => (
        <path
          key={angle}
          d="M12 2.5V21.5"
          stroke="currentColor"
          strokeWidth="1.8"
          transform={`rotate(${angle} 12 12)`}
        />
      ))}
    </svg>
  );
}
function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="station-dialog"
      aria-label={title}
      onCancel={close}
    >
      <div className="modal-title">
        <h2>{title}</h2>
        <button className="icon-button" onClick={close} aria-label="关闭对话框">
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
function initialTheme(): "light" | "dark" {
  try {
    return localStorage.getItem("niuniu-ai-connect.theme") === "dark"
      ? "dark"
      : "light";
  } catch {
    return "light";
  }
}
export default function App() {
  const [theme, setTheme] = useState(initialTheme);
  const [step, setStep] = useState(0);
  const [furthest, setFurthest] = useState(0);
  const [user, setUser] = useState<AccountUser | null>(null);
  const [savedLogin, setSavedLogin] = useState<LoginInfo>(NO_LOGIN_INFO);
  const [storageError, setStorageError] = useState(false);
  const startupLogin = useRef<ReturnType<typeof initialLogin> | null>(null);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const defaultCodexClient = status?.bundledCodex ? "codex" : "codex-desktop";
  const [chosenClient, setClient] = useState<Client>();
  const availableClients = clients.filter(item => !channel || channel.clients.includes(item.id));
  const preferredClient = channel?.platform === "anthropic" || channel?.platform === "antigravity" ? "claude" : defaultCodexClient;
  const client = availableClients.find(item => item.id === chosenClient)?.id
    ?? availableClients.find(item => item.id === preferredClient)?.id ?? availableClients[0]?.id ?? defaultCodexClient;
  const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [selection, setSelection] = useState<ModelSelection>(EMPTY_SELECTION);
  const [query, setQuery] = useState("");
  const [toolSearch, setToolSearch] = useState<ToolSearchMode>("auto");
  const [options, setOptions] = useState(DEFAULT_OPTIONS);
  const [effortModel, setEffortModel] = useState("");
  const effectiveOptions = selectedOptions(client, selection.ids, { ...options,
    reasoningEffort: effortModel === selection.defaultId ? options.reasoningEffort : undefined });
  const [review, setReview] = useState<{ key: string; modelKey: string; value?: SetupPreview; error?: string } | null>(null);
  const modelKey = JSON.stringify([discovery?.discoveryId, selection.defaultId]);
  const previewKey = JSON.stringify([discovery?.discoveryId, selection, toolSearch, effectiveOptions]);
  const preview = review?.key === previewKey ? review.value : undefined;
  const previewError = review?.key === previewKey ? review.error : undefined;
  useEffect(() => {
    if (!discovery || !selection.ids.length || !nativeAvailable) return;
    let active = true;
    const timer = window.setTimeout(() => {
      previewConfig({ discoveryId: discovery.discoveryId, selectedModels: selection.ids,
        defaultModel: selection.defaultId, toolSearch, options: effectiveOptions })
        .then(value => { if (active) setReview({ key: previewKey, modelKey, value }); })
        .catch(error => { if (active) setReview({ key: previewKey, modelKey, error: typeof error === "string" ? error : "无法检查导入设置，请重新获取模型。" }); });
    }, 150);
    return () => { active = false; window.clearTimeout(timer); };
  }, [previewKey]);
  const [busy, setBusy] = useState<"login" | "channels" | "logout" | "discover" | "import" | "launch" | null>(nativeAvailable ? "login" : null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [restored, setRestored] = useState(false);
  const [showRestore, setShowRestore] = useState(false);
  const [about, setAbout] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const selectedClient = clients.find((item) => item.id === client)!;
  const clientStatus = status?.clients.find((item) => item.client === client);
  const codexStatus = status?.clients.find((item) => item.client === "codex");
  const useBundledTerminal = status?.bundledCodex && client === "codex";
  const disabled = busy !== null;
  const family = clientFamily(client);
  const matching =
    discovery?.models.filter((model) =>
      `${model.id} ${model.name}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    ) ?? [];
  function selectable(id: string) {
    return modelSelectable(client, id) && (family === "codex" || discovery?.capabilities?.models[id]?.messages.status !== "unsupported");
  }
  const selectableMatching = matching.filter((model) => selectable(model.id));
  const allMatchingSelected =
    selectableMatching.length > 0 &&
    selectableMatching.every((model) => selection.ids.includes(model.id));

  async function refresh() {
    if (nativeAvailable) setStatus(await readStatus());
  }
  async function launchTerminal() {
    setError("");
    setBusy("launch");
    try {
      await openCodexTerminal();
    } catch (cause) {
      setError(typeof cause === "string" ? cause : "打开 Codex 终端失败。");
    } finally {
      setBusy(null);
    }
  }
  useEffect(() => {
    refresh().catch(() => setError("无法读取客户端状态，请重新打开连接器。"));
    let active = true;
    if (nativeAvailable) {
      startupLogin.current ??= initialLogin();
      startupLogin.current.then(async ({ user, saved, result }) => {
        if (!active) return;
        setSavedLogin(saved);
        if (result?.state === "verify") setChallenge(result.email);
        const current = user ?? (result?.state === "signedIn" ? result.user : null);
        if (current) {
          setUser(current);
          await loadChannels();
        }
      }).catch(async cause => {
        if (!active) return;
        await refreshLoginInfo();
        reportError(cause, "自动登录失败，请手动登录。");
      }).finally(() => { if (active) setBusy(null); });
    }
    return () => { active = false; };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("niuniu-ai-connect.theme", theme);
    } catch {
      /* Session theme still works. */
    }
  }, [theme]);
  useEffect(() => {
    scrollArea.current?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [step, result]);
  function clearDiscovery() {
    setDiscovery(null);
    setToolSearch("auto");
    setOptions(DEFAULT_OPTIONS);
    setReview(null);
    setSelection(EMPTY_SELECTION);
    setQuery("");
    setError("");
    setResult(null);
    setRestored(false);
  }
  function resetAccount() {
    clearDiscovery();
    setUser(null);
    setChallenge(null);
    setChannels(null);
    setChannel(null);
    setClient(undefined);
    setStep(0);
    setFurthest(0);
  }
  async function refreshLoginInfo() {
    try {
      setSavedLogin(await readLoginInfo());
      setStorageError(false);
    } catch {
      setSavedLogin(NO_LOGIN_INFO);
      setStorageError(true);
    }
  }
  async function forgetLogin() {
    setBusy("logout");
    try {
      await forgetSavedLogin();
      await refreshLoginInfo();
      setError("");
    } catch (cause) {
      reportError(cause, "清除保存的账号失败。");
    } finally { setBusy(null); }
  }
  function reportError(cause: unknown, fallback: string) {
    const detail = cause && typeof cause === "object" ? cause as { kind?: string; message?: string } : null;
    if (detail?.kind === "signedOut" || detail?.kind === "challengeExpired") resetAccount();
    if (detail?.kind === "channelChanged") {
      clearDiscovery();
      setChannel(null);
      setChannels(null);
      setFurthest(1);
      setStep(1);
    }
    setError(typeof cause === "string" ? cause : detail?.message || fallback);
  }
  async function loadChannels() {
    clearDiscovery();
    setChannels(null);
    setChannel(null);
    setClient(undefined);
    setFurthest(1);
    setStep(1);
    setBusy("channels");
    try {
      setChannels(await readChannels());
    } catch (cause) {
      reportError(cause, "无法读取可用渠道。");
    } finally {
      setBusy(null);
    }
  }
  async function signIn(submit: () => Promise<LoginResult>) {
    if (disabled) return;
    if (!nativeAvailable) {
      setError("请在牛牛 AI 连接器桌面版中登录。");
      return;
    }
    setError("");
    setBusy("login");
    try {
      const response = await submit();
      if (response.state === "verify") {
        setChallenge(response.email);
      } else {
        setChallenge(null);
        setUser(response.user);
        await loadChannels();
        await refreshLoginInfo();
        if (response.warning) setError(response.warning);
      }
    } catch (cause) {
      reportError(cause, "登录失败，请重试。");
    } finally {
      setBusy(null);
    }
  }
  async function signOut() {
    setBusy("logout");
    try {
      await logoutAccount();
      resetAccount();
    } catch (cause) {
      resetAccount();
      reportError(cause, "无法确认官网会话注销。");
    } finally {
      await refreshLoginInfo();
      setBusy(null);
    }
  }
  function changeChannel(next: Channel) {
    if (next.id === channel?.id) return;
    clearDiscovery();
    setChannel(next);
    setClient(undefined);
    setFurthest(1);
  }
  function changeClient(next: Client) {
    if (next === client) return;
    setClient(next);
    clearDiscovery();
    setFurthest(2);
  }
  function go(next: number) {
    setStep(next);
    setFurthest((current) => Math.max(current, next));
    setError("");
  }
  async function fetchModels() {
    if (disabled || !user || !channel || !channel.clients.includes(client)) return;
    clearDiscovery();
    setFurthest(2);
    if (!nativeAvailable) {
      setError("这是界面预览，请在桌面应用中获取模型并导入。");
      return;
    }
    setBusy("discover");
    try {
      const fetched = await discoverModels(client, channel.id);
      setDiscovery(fetched);
      go(3);
    } catch (error) {
      reportError(error, "获取失败，请稍后重试。");
    } finally {
      setBusy(null);
    }
  }
  async function importSelected() {
    if (disabled || !discovery || !selection.ids.length || !preview || preview.blocked) return;
    setBusy("import");
    setError("");
    try {
      const imported = await importConfig({
        discoveryId: discovery.discoveryId,
        selectedModels: selection.ids,
        defaultModel: selection.defaultId,
        toolSearch,
        options: effectiveOptions,
      });
      setResult(imported);
      setDiscovery(null);
      try {
        await refresh();
      } catch {
        setError("配置已导入，但状态刷新失败。请重新打开应用查看备份。");
      }
    } catch (error) {
      reportError(error, "导入失败，请稍后重试。");
    } finally {
      setBusy(null);
    }
  }
  async function restoredClient(next: Client) {
    clearDiscovery();
    setClient(next === "codex" ? defaultCodexClient : next);
    setChannel(null);
    setChannels(null);
    setRestored(true);
    setStep(0);
    setFurthest(0);
    await refresh();
  }
  function startAgain() {
    if (user) void loadChannels();
    else resetAccount();
  }
  function toggleModel(id: string, checked: boolean) {
    setSelection((current) =>
      selectModels(
        current,
        checked
          ? [...current.ids, id]
          : current.ids.filter((value) => value !== id),
      ),
    );
  }
  const stepValues = [
    user?.email,
    channel?.name,
    furthest >= 2 ? selectedClient.name : undefined,
    result?.model || selection.defaultId,
  ];
  const loginStep = step === 0 && !result && !user;
  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="brand">
          <BrandIcon />
          <div className="brand-type">
            <span className="brand-wordmark">牛牛 AI</span>
            <span className="brand-product">Connect</span>
          </div>
        </div>
        <div className="header-actions">
          {status?.bundledCodex && codexStatus?.configExists && !codexStatus.pending && !(result && useBundledTerminal) && (
            <button className="utility-button terminal-shortcut" onClick={launchTerminal} disabled={disabled}
              aria-label="打开 Codex 终端" title="打开 Codex 终端">
              <Terminal size={16} /><span>打开 Codex 终端</span>
            </button>
          )}
          <button
            className="utility-button"
            onClick={() => setShowRestore(true)}
            disabled={disabled}
            title="恢复原配置"
            aria-label="恢复原配置"
          >
            <RotateCcw size={15} />
            <span>恢复原配置</span>
          </button>
          <button
            className="icon-button theme-button"
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            aria-label={theme === "light" ? "切换深色外观" : "切换浅色外观"}
            title={theme === "light" ? "深色外观" : "浅色外观"}
          >
            {theme === "light" ? <Moon size={17} /> : <Sun size={17} />}
          </button>
          <button className="icon-button" onClick={() => setAbout(true)} aria-label="关于连接器" title={`关于连接器 · v${version}`}>
            <Info size={17} />
          </button>
        </div>
      </header>
      <nav className="stepper" aria-label="配置步骤">
        <span className="nav-label" aria-hidden="true">配置步骤</span>
        <ol>
          {steps.map(({ title, icon: Icon }, index) => (
            <li
              key={title}
              className={`${step === index && !result ? "current" : ""} ${index < step || result ? "complete" : ""}`}
            >
              <button
                disabled={
                  disabled ||
                  !!result ||
                  index > furthest ||
                  (index === 3 && !discovery)
                }
                onClick={() => go(index)}
                aria-current={step === index && !result ? "step" : undefined}
              >
                <span className="step-icon" aria-hidden="true"><Icon size={17} /></span>
                <span className="step-copy">
                  <span>{title}</span>
                  {stepValues[index] && <small title={stepValues[index]}>{stepValues[index]}</small>}
                </span>
                {(index < step || result) && <Check className="step-done" size={13} aria-label="已完成" />}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <div className="rail-foot">
        <ShieldCheck size={17} /><span>导入前自动备份原配置</span>
      </div>
      <div className="workspace">
        {(!nativeAvailable || status?.sandbox) && (
          <div className="preview-label" role="status">
            {!nativeAvailable ? "网页预览，登录与导入请使用桌面版。" : "测试模式，使用独立配置目录。"}
          </div>
        )}
        <section
          className={`wizard-card${loginStep ? " signin" : ""}`}
          aria-labelledby="step-title"
          aria-busy={disabled}
        >
          <div className="wizard-body" ref={scrollArea}>
            <div className="step-panel">
              {result ? (
                <div className="success-content" role="status">
                  <span className="success-mark">
                    <Check size={28} strokeWidth={1.7} />
                  </span>
                  <h1 id="step-title" ref={heading} tabIndex={-1}>
                    {useBundledTerminal ? "Codex 终端已配置" : "配置已写入，等待客户端重启"}
                  </h1>
                  <p>{selectedClient.name} · 已保存所选渠道和模型</p>
                  <div className="result-summary">
                    <div>
                      <span>渠道</span>
                      <strong>{channel?.name}</strong>
                    </div>
                    <div>
                      <span>默认模型</span>
                      <strong className="mono">{result.model}</strong>
                    </div>
                    <div>
                      <span>已导入模型</span>
                      <strong>{result.selectedModels.length} 个</strong>
                    </div>
                  </div>
                  <div className="result-models">
                    {result.selectedModels.map((id) => (
                      <span key={id}>{id}</span>
                    ))}
                  </div>
                  <div className="activation-guide">
                    <strong>接下来</strong>
                    <ol>
                      {result.nextSteps.map((text) => (
                        <li key={text}>{text}</li>
                      ))}
                    </ol>
                    <p>打开客户端后发送一条消息，可在官网用量记录中核对渠道。</p>
                  </div>
                  {result.warnings.length > 0 && (
                    <details className="compatibility-details">
                      <summary>兼容性提示</summary>
                      {result.warnings.map((text) => (
                        <p key={text}>{text}</p>
                      ))}
                    </details>
                  )}
                </div>
              ) : (
                <>
                  <div className="card-heading">
                    <h1 id="step-title" ref={heading} tabIndex={-1}>
                      {
                        [
                          user ? "已登录牛牛官网" : challenge !== null ? "两步验证" : "登录牛牛账号",
                          "选择渠道",
                          "选择客户端",
                          "选择模型",
                        ][step]
                      }
                    </h1>
                    {step !== 1 && <p>
                      {
                        [
                          user ? user.email : challenge !== null ? "打开验证器，输入当前的六位数字。" : "使用官网账号登录，查看已开通的渠道。",
                          "",
                          `「${channel?.name}」支持以下入口。`,
                          "勾选需要的模型，并指定一个默认模型。",
                        ][step]
                      }
                    </p>}
                  </div>
                  {step === 0 && !user && (
                    <AccountForm key={JSON.stringify([savedLogin.email, savedLogin.autoLogin])} challenge={challenge} disabled={disabled}
                      saved={savedLogin} storageError={storageError} onForget={forgetLogin} signingIn={busy === "login"}
                      onLogin={(email, password, options) => void signIn(() => loginAccount(email, password, options))}
                      onVerify={code => void signIn(() => verifyAccount(code))}
                      onCancel={signOut} />
                  )}
                  {step === 0 && user && (
                    <div className="step-content">
                      <button className="secondary-button" onClick={signOut} disabled={disabled}>退出账号</button>
                    </div>
                  )}
                  {step === 1 && user && (
                    <Channels email={user.email} channels={channels} selected={channel?.id ?? null}
                      loading={busy === "channels"} disabled={disabled} onSelect={changeChannel}
                      onRefresh={loadChannels} onLogout={signOut} />
                  )}
                  {step === 2 && channel && (
                    <div className="step-content">
                      <fieldset className="client-entries" disabled={disabled}>
                        <legend className="sr-only">选择客户端入口</legend>
                        {families.map(group => {
                          const entries = availableClients.filter(item => clientFamily(item.id) === group.id);
                          if (!entries.length) return null;
                          return (
                            <div className="client-group" key={group.id}>
                              <div className="group-heading"><ClientIcon client={group.id} size={17} />{group.name}</div>
                              <div className="entry-grid">
                                {entries.map(item => (
                                  <label key={item.id} className={`edition-option${client === item.id ? " is-selected" : ""}`}>
                                    <input type="radio" name="edition" value={item.id} checked={client === item.id}
                                      onChange={() => changeClient(item.id)} />
                                    <span className="edition-copy">
                                      <strong>{item.id === "codex" && status?.bundledCodex ? "内置 Codex 终端" : item.name}</strong>
                                      <small>{item.id === "codex" && status?.bundledCodex ? "选择项目文件夹即可启动" : item.hint}</small>
                                    </span>
                                    <span className="radio-indicator" aria-hidden="true" />
                                  </label>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </fieldset>
                      <div className="client-detection">
                        <span
                          className={`detection-dot ${useBundledTerminal || clientStatus?.compatibility.installed ? "found" : ""}`}
                        />
                        <span>
                          {!nativeAvailable
                            ? "桌面应用会自动检测安装情况"
                            : useBundledTerminal
                              ? "内置 Codex 终端可用"
                              : !clientStatus
                                ? "正在检查客户端…"
                                : clientStatus.compatibility.installed
                                  ? `已检测到 ${selectedClient.name}${clientStatus.compatibility.version ? ` ${clientStatus.compatibility.version}` : ""}`
                                  : "未在常用位置检测到，可先保存配置"}
                        </span>
                      </div>
                      {clientStatus?.compatibility.blocked && (
                        <p className="inline-note blocking-note">
                          {clientStatus.compatibility.blocked}
                        </p>
                      )}
                      {!!clientStatus?.compatibility.warnings.length && (
                        <details className="compatibility-details">
                          <summary>查看兼容性说明</summary>
                          {clientStatus.compatibility.warnings.map((text) => (
                            <p key={text}>{text}</p>
                          ))}
                        </details>
                      )}
                      <p className="inline-note">
                        获取模型时会复用该渠道的有效密钥。首次使用且渠道下没有密钥时，会自动在你的官网账号中创建一把。
                      </p>
                    </div>
                  )}
                  {step === 3 && discovery && (
                    <div className="step-content model-content">
                      <div className="model-toolbar">
                        <div className="search-field">
                          <Search size={16} />
                          <input
                            aria-label="搜索模型"
                            placeholder="搜索模型名称…"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            disabled={disabled}
                            autoComplete="off"
                          />
                        </div>
                        <span className="model-count">
                          {discovery.models.length} 个模型
                        </span>
                      </div>
                      {!discovery.models.some(model => selectable(model.id)) && (
                        <p className="inline-note blocking-note">该渠道没有适合 {selectedClient.name} 的模型。请返回选择其他渠道或客户端。</p>
                      )}
                      <div className="list-heading">
                        <span>
                          {query ? `找到 ${matching.length} 个` : "可用模型"}
                        </span>
                        <button
                          className="text-button"
                          disabled={disabled || !selectableMatching.length}
                          onClick={() =>
                            setSelection((current) =>
                              selectModels(
                                current,
                                allMatchingSelected
                                  ? current.ids.filter(
                                      (id) =>
                                        !selectableMatching.some(
                                          (model) => model.id === id,
                                        ),
                                    )
                                  : [
                                      ...current.ids,
                                      ...selectableMatching.map(
                                        (model) => model.id,
                                      ),
                                    ],
                              ),
                            )
                          }
                        >
                          {allMatchingSelected
                            ? "取消选择"
                            : query
                              ? "选择搜索结果"
                              : "全选"}
                        </button>
                      </div>
                      <div
                        className="model-list"
                        role="group"
                        aria-label="勾选要导入的模型"
                      >
                        {matching.map((model) => {
                          const checked = selection.ids.includes(model.id);
                          const isDefault = model.id === selection.defaultId;
                          return (
                            <div
                              key={model.id}
                              className={`model-row ${checked ? "is-checked" : ""}`}
                            >
                              <label>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={
                                    !selectable(model.id) ||
                                    disabled ||
                                    (!checked && selection.ids.length >= MAX_MODELS)
                                  }
                                  onChange={(event) =>
                                    toggleModel(model.id, event.target.checked)
                                  }
                                  aria-label={`导入 ${model.id}`}
                                />
                                <span className="checkbox-mark" aria-hidden="true">
                                  {checked && <Check size={12} strokeWidth={2.7} />}
                                </span>
                                <span className="model-name">
                                  <strong>{model.name}</strong>
                                  {model.name !== model.id && (
                                    <small>{model.id}</small>
                                  )}
                                </span>
                              </label>
                              {!selectable(model.id) && (
                                <span className="model-unavailable">
                                  不兼容此入口
                                </span>
                              )}
                              {checked && (
                                <button
                                  className={`default-model ${isDefault ? "active" : ""}`}
                                  aria-label={`将 ${model.id} 设为默认模型`}
                                  aria-pressed={isDefault}
                                  onClick={() =>
                                    setSelection((current) => ({
                                      ...current,
                                      defaultId: model.id,
                                    }))
                                  }
                                  disabled={disabled}
                                >
                                  {isDefault ? (
                                    <>
                                      <span />
                                      默认模型
                                    </>
                                  ) : (
                                    "设为默认"
                                  )}
                                </button>
                              )}
                            </div>
                          );
                        })}
                        {!matching.length && (
                          <div className="empty-models">
                            <Search size={22} />
                            <p>没有找到匹配的模型</p>
                            <button
                              className="text-button"
                              onClick={() => setQuery("")}
                            >
                              清空搜索
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="selection-summary" aria-live="polite">
                        <span>
                          已选择 <strong>{selection.ids.length}</strong> 个模型
                          {selection.ids.length >= MAX_MODELS && "（已达上限）"}
                        </span>
                        {selection.ids.length > 0 ? (
                          <span className="default-summary">
                            默认：
                            <b title={selection.defaultId}>{selection.defaultId}</b>
                          </span>
                        ) : (
                          <span>请至少勾选一个</span>
                        )}
                      </div>
                      {selection.ids.length > 0 && (
                        <div className="capability-review" aria-live="polite">
                          {family === "claude" && <label className="capability-setting">
                            <span>工具按需加载</span>
                            <select aria-label="工具按需加载" value={toolSearch} disabled={disabled}
                              onChange={event => setToolSearch(event.target.value as ToolSearchMode)}>
                              <option value="auto">自动（已验证支持时开启）</option>
                              <option value="disabled">关闭</option>
                              <option value="enabled">手动开启</option>
                            </select>
                          </label>}
                          <SetupOptionsPanel client={client} models={selection.ids} value={effectiveOptions}
                            reasoningLevels={review?.modelKey === modelKey ? review.value?.reasoningLevels : undefined}
                            change={next => { setEffortModel(selection.defaultId); setOptions(next); }} disabled={disabled} />
                          {preview ? <>
                            {family !== "codex" && <p><strong>{preview.summary}</strong></p>}
                            {(preview.details.length > 0 || preview.warnings.length > 0) && <details className="setup-options"><summary>配置详情</summary>
                              {preview.details.map(text => <p key={text}>{text}</p>)}
                              {preview.warnings.map(text => <p key={text} className="capability-warning">{text}</p>)}
                            </details>}
                            {preview.blocked && <p className="blocking-note" role="alert">{preview.blocked}</p>}
                          </> : previewError && <p className="blocking-note" role="alert">{previewError}</p>}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
              {(error || clientStatus?.pending || restored) && (
                <div className="feedback-area">
                  {clientStatus?.pending && (
                    <div className="notice notice-error" role="alert">
                      <CircleAlert size={16} />
                      <p>上次导入被中断，请先点右上角「恢复原配置」。</p>
                    </div>
                  )}
                  {error && (
                    <div className="notice notice-error" role="alert">
                      <CircleAlert size={16} />
                      <p>{error}</p>
                      <button
                        className="icon-button"
                        aria-label="关闭提示"
                        onClick={() => setError("")}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  )}
                  {restored && (
                    <div className="notice notice-success" role="status">
                      <Check size={17} />
                      <p>已恢复 {selectedClient.name} 导入前的配置。</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
          {!loginStep && (
            <div className="card-actions">
              <div className="card-actions-inner">
                {result ? (
                  <>
                    {useBundledTerminal ? (
                      <button className="back-button" onClick={startAgain} disabled={disabled}>配置另一个客户端</button>
                    ) : <span className="action-hint">
                      <ShieldCheck size={14} />
                      原配置已备份
                    </span>}
                    <button className="primary-button" disabled={disabled} onClick={useBundledTerminal ? launchTerminal : startAgain}>
                      {useBundledTerminal ? <><Terminal size={16} />打开 Codex 终端</> : <>配置另一个客户端<ArrowRight size={16} /></>}
                    </button>
                  </>
                ) : (
                  <>
                    {step > 0 ? (
                      <button
                        className="back-button"
                        onClick={() => go(step - 1)}
                        disabled={disabled}
                      >
                        <ArrowLeft size={15} />
                        上一步
                      </button>
                    ) : (
                      <span />
                    )}
                    {step === 0 && user && (
                      <button className="primary-button" disabled={disabled} onClick={loadChannels}>选择渠道<ArrowRight size={16} /></button>
                    )}
                    {step === 1 && (
                      <button className="primary-button" disabled={disabled || !channel} onClick={() => go(2)}>选择客户端<ArrowRight size={16} /></button>
                    )}
                    {step === 2 && (
                      <button className="primary-button" onClick={fetchModels}
                        disabled={disabled || !channel || !!clientStatus?.compatibility.blocked || !!clientStatus?.pending}>
                        {busy === "discover" ? <><LoaderCircle className="spinning" size={16} />正在获取模型…</>
                          : <>获取可用模型<ArrowRight size={16} /></>}
                      </button>
                    )}
                    {step === 3 && (
                      <button
                        className="primary-button"
                        disabled={
                          disabled ||
                          !selection.ids.length ||
                          !discovery ||
                          !preview ||
                          !!preview.blocked ||
                          !!clientStatus?.pending ||
                          !!clientStatus?.compatibility.blocked
                        }
                        onClick={importSelected}
                      >
                        {busy === "import" ? (
                          <>
                            <LoaderCircle className="spinning" size={16} />
                            正在导入…
                          </>
                        ) : (
                          <>
                            导入 {selectedClient.name}
                            <ArrowRight size={16} />
                          </>
                        )}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
      {showRestore && (
        <RestorePanel
          initialClient={client}
          onClose={() => setShowRestore(false)}
          onRestored={restoredClient}
        />
      )}
      {about && (
        <Modal title="牛牛 AI 连接器" close={() => setAbout(false)}>
          <p className="dialog-intro">v{version} · 本地 API 配置器</p>
          <p className="about-copy">
            基于 SuperGPT Connect 和 CC Switch 制作，采用 MIT 许可。保留 Jason
            Young 与 SuperGPT Connect contributors 的版权声明，完整许可随应用附带。
          </p>
          <p className="about-copy">
            牛牛 AI 官网 api.niuniuai3.cn · 客服 QQ 2807694702
          </p>
          <p className="about-copy">
            保存的密码由 macOS 钥匙串或 Windows 用户加密保护，可在登录页清除。导入时，所选渠道的密钥会写入目标客户端的本地配置。
          </p>
          <div className="dialog-actions">
            <button className="primary-button" onClick={() => setAbout(false)}>
              知道了
            </button>
          </div>
        </Modal>
      )}
    </main>
  );
}
