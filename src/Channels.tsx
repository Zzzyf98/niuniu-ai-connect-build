import { useState } from "react";
import { RefreshCw, Search, X } from "lucide-react";
import { clients } from "./clients";
import type { Channel } from "./native";

interface Props {
  email: string;
  channels: Channel[] | null;
  selected: number | null;
  disabled: boolean;
  loading: boolean;
  onSelect: (channel: Channel) => void;
  onRefresh: () => void;
  onLogout: () => void;
}

export default function Channels({ email, channels, selected, disabled, loading, onSelect, onRefresh, onLogout }: Props) {
  const [query, setQuery] = useState("");
  const getEntries = (channel: Channel) =>
    clients.filter(client => channel.clients.includes(client.id)).map(client => client.name).join(" · ");
  const search = query.trim().toLowerCase();
  const matches = channels?.filter(channel =>
    `${channel.name} ${getEntries(channel)}`.toLowerCase().includes(search)) ?? [];
  return (
    <div className="step-content channel-content">
      <div className="account-bar">
        <span title={email}>{email}</span>
        <button type="button" className="text-button" onClick={onLogout} disabled={disabled}>切换账号</button>
      </div>
      <div className="channel-tools">
        <div className="search-field">
          <Search size={16} aria-hidden="true" />
          <input aria-label="搜索渠道" placeholder="搜索渠道名称或客户端" value={query}
            onChange={event => setQuery(event.target.value)} disabled={disabled || !channels?.length} />
          {!!query && <button type="button" className="icon-button search-clear" aria-label="清空渠道搜索" onClick={() => setQuery("")}><X size={14} /></button>}
        </div>
        <button type="button" className="utility-button" onClick={onRefresh} disabled={disabled}>
          <RefreshCw size={14} className={loading ? "spinning" : undefined} />刷新
        </button>
      </div>
      {loading ? <p className="inline-note" role="status">正在读取账号可用渠道…</p>
        : channels?.length ? (
          <>
          <p className="list-heading" role="status">{search ? `找到 ${matches.length} 个渠道` : `可用渠道（${channels.length}）`}</p>
          <fieldset className="channel-list" disabled={disabled}>
            <legend className="sr-only">选择一个渠道</legend>
            {matches.map(channel => (
                  <label key={channel.id} className={`channel-option${selected === channel.id ? " is-selected" : ""}`}>
                    <input type="radio" name="channel" checked={selected === channel.id} disabled={!channel.clients.length}
                      onChange={() => onSelect(channel)} value={channel.id} />
                    <span className="edition-copy">
                      <strong>{channel.name}</strong>
                      <small>{getEntries(channel) || "此渠道需要使用其他客户端"}</small>
                    </span>
                    <span className="radio-indicator" aria-hidden="true" />
                  </label>
            ))}
          </fieldset>
          {!matches.length && <div className="empty-models"><Search size={20} /><p>没有找到匹配的渠道</p>
            <button type="button" className="text-button" onClick={() => setQuery("")}>清空搜索</button></div>}
          </>
        ) : <p className="inline-note" role="status">{channels
            ? "这个账号目前没有可用渠道。请在官网查看渠道权限，再点击「刷新」。"
            : "点击「刷新」重新加载渠道。"}
          </p>}
    </div>
  );
}
