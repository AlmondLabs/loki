import type { AccountView } from "../../../core/frame-types.ts";
import { Button, Field } from "../components";
import type { AccountsApi } from "./accounts";
import { Setting } from "./layout";

export interface JiraConnect {
  owner_agent_id: string;
  site: string;
  email: string;
  token: string;
  account_id: string | null;
}

export interface JiraForm {
  reconnecting: { account_id: string; owner_agent_id: string } | null;
  site: string;
  email: string;
  token: string;
}

export function jiraConnectOf(form: JiraForm, owner: string | null): JiraConnect | null {
  const [site, email, token] = [form.site.trim(), form.email.trim(), form.token.trim()];
  const ownerId = form.reconnecting?.owner_agent_id ?? owner;
  return ownerId && site && email && token ? { owner_agent_id: ownerId, site, email, token, account_id: form.reconnecting?.account_id ?? null } : null;
}

export function JiraConnectSetting({
  state,
  connecting,
  onOpen,
}: {
  state: { ready: boolean; reason: string | null };
  connecting: boolean;
  onOpen: (form: JiraForm) => void;
}) {
  return (
    <Setting label="Jira" help={state.reason ?? "Asks for your site's address, your Atlassian email and an API token."}>
      <Button tone="positive" disabled={!state.ready || connecting} onClick={() => onOpen({ reconnecting: null, site: "", email: "", token: "" })}>
        Connect Jira…
      </Button>
    </Setting>
  );
}

export function JiraConnectForm({
  api,
  owner,
  form,
  onForm,
  connecting,
  onConnecting,
  onNotice,
  apply,
}: {
  api: AccountsApi;
  owner: string | null;
  form: JiraForm | null;
  onForm: (form: JiraForm | null) => void;
  connecting: boolean;
  onConnecting: (connecting: boolean) => void;
  onNotice: (notice: string | null) => void;
  apply: (r: AccountView[] | string) => void;
}) {
  if (!form) return null;
  const input = jiraConnectOf(form, owner);
  const siteId = "jira-connect-site";
  const emailId = "jira-connect-email";
  const tokenId = "jira-connect-token";
  const connect = async (ready: JiraConnect) => {
    if (connecting) return;
    onConnecting(true);
    let r: AccountView[] | string;
    try {
      r = await api.connectJira(ready);
    } catch (e) {
      onConnecting(false);
      throw e;
    }
    onConnecting(false);
    if (typeof r === "string") return onNotice(r);
    onForm(null);
    onNotice(null);
    apply(r);
  };
  return (
    <div className="grid gap-2">
      <Setting
        label={form.reconnecting ? `A new API token for ${form.site}` : "Jira site, email and API token"}
        help="The site's address as in acme.atlassian.net, your Atlassian email, and an API token from that account's security settings, kept in the keychain."
      />
      <label htmlFor={siteId} className="loki-label">
        Site address
      </label>
      <Field id={siteId} size="sm" value={form.site} onChange={(e) => onForm({ ...form, site: e.target.value })} placeholder="Site address" mono />
      <label htmlFor={emailId} className="loki-label">
        Atlassian email
      </label>
      <Field id={emailId} size="sm" value={form.email} onChange={(e) => onForm({ ...form, email: e.target.value })} placeholder="Email" mono />
      <label htmlFor={tokenId} className="loki-label">
        API token
      </label>
      <Field
        id={tokenId}
        size="sm"
        value={form.token}
        onChange={(e) => onForm({ ...form, token: e.target.value })}
        placeholder="API token"
        type="password"
        mono
      />
      <div className="flex items-center gap-2 py-2">
        <Button size="sm" tone="positive" disabled={!input || connecting} onClick={() => input && void connect(input)}>
          {form.reconnecting ? "Reconnect Jira" : "Connect"}
        </Button>
        <Button size="sm" disabled={connecting} onClick={() => onForm(null)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
