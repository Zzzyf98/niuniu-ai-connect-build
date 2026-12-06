import { useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff, KeyRound, LoaderCircle, LockKeyhole, Mail } from "lucide-react";
import type { LoginInfo, LoginOptions } from "./native";

interface Props {
  challenge: string | null;
  disabled: boolean;
  signingIn: boolean;
  saved: LoginInfo;
  storageError: boolean;
  onLogin: (email: string, password: string | null, options: LoginOptions) => void;
  onForget: () => void;
  onVerify: (code: string) => void;
  onCancel: () => void;
}

export default function AccountForm({ challenge, disabled, signingIn, saved, storageError, onLogin, onVerify, onCancel, onForget }: Props) {
  const [visible, setVisible] = useState(false);
  const [email, setEmail] = useState(saved.email ?? "");
  const [rememberPassword, setRemember] = useState(!!saved.email);
  const [autoLogin, setAuto] = useState(saved.autoLogin);
  const canUseSaved = !!saved.email && email.trim().toLowerCase() === saved.email.toLowerCase();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const form = event.currentTarget;
    const secret = form.elements.namedItem(challenge === null ? "password" : "code") as HTMLInputElement;
    const value = secret.value;
    secret.value = "";
    setVisible(false);
    if (challenge === null) {
      onLogin(email.trim(), value || null, { rememberPassword, autoLogin });
    } else {
      onVerify(value);
    }
  }
  return (
    <form id="account-form" className="step-content account-form" onSubmit={submit}>
      {challenge === null ? (
        <>
          <label className="field-label" htmlFor="account-email">官网注册邮箱</label>
          <div className="secret-field">
            <Mail size={17} />
            <input id="account-email" name="email" type="email" placeholder="name@example.com" value={email} onChange={event => setEmail(event.target.value)}
              autoComplete="username" autoCapitalize="none" spellCheck={false} required disabled={disabled} />
          </div>
          <label className="field-label" htmlFor="account-password">密码</label>
          <div className="secret-field">
            <LockKeyhole size={17} />
            <input id="account-password" name="password" type={visible ? "text" : "password"}
              placeholder={canUseSaved ? "密码已保存，可直接登录或输入新密码" : "牛牛官网密码"}
              autoComplete="off" required={!canUseSaved} disabled={disabled} />
            <button className="icon-button" type="button" onClick={() => setVisible(!visible)}
              disabled={disabled} aria-label={visible ? "隐藏密码" : "显示密码"} aria-pressed={visible}>
              {visible ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>
          {saved.supported && <div className="login-options">
            <label><input type="checkbox" checked={rememberPassword} disabled={disabled}
              onChange={event => { setRemember(event.target.checked); if (!event.target.checked) setAuto(false); }} />保存密码</label>
            <label><input type="checkbox" checked={autoLogin} disabled={disabled}
              onChange={event => { setAuto(event.target.checked); if (event.target.checked) setRemember(true); }} />自动登录</label>
          </div>}
        </>
      ) : (
        <>
          <label className="field-label" htmlFor="account-code">{challenge} 的两步验证码</label>
          <div className="secret-field">
            <KeyRound size={17} />
            <input id="account-code" name="code" type="text" inputMode="numeric" autoComplete="one-time-code"
              placeholder="验证器中的六位数字" pattern="[0-9]{6}" maxLength={6} required disabled={disabled} />
          </div>
        </>
      )}
      <button type="submit" className="primary-button login-submit" disabled={disabled}>
        {signingIn ? <><LoaderCircle className="spinning" size={16} />正在验证…</>
          : <>{challenge === null ? "登录并选择渠道" : "验证并登录"}<ArrowRight size={16} /></>}
      </button>
      {challenge !== null ? (
        <button type="button" className="text-button login-link" onClick={onCancel} disabled={disabled}>返回邮箱登录</button>
      ) : (
        <>
          {saved.supported && <p className="key-destination"><LockKeyhole size={14} />密码受本机系统保护。自动登录仍需通过账号的两步验证。</p>}
          {(saved.email || storageError) && <button className="text-button login-link" type="button" onClick={onForget}
            disabled={disabled}>清除本机保存的账号和密码</button>}
        </>
      )}
    </form>
  );
}
