// Mail layer over the Gmail API. The refresh token is swapped for a short-lived access token by Google's
// official auth library before each call. invalid_grant is surfaced as InvalidGrant so the caller can raise the alert.
import { OAuth2Client } from "google-auth-library";

export class InvalidGrant extends Error { constructor(msg: string) { super(msg); this.name = "InvalidGrant"; } }

export interface InMessage { id: string; threadId: string; from: string; subject: string; messageId: string; date: string; body: string }
export interface OutMail { to: string; bcc?: string; subject: string; text: string; html?: string; inReplyTo?: string; references?: string; threadId?: string }

export interface Mail {
  /** Message ids from the given sender received after `afterEpochSec` that do not carry the processed label. */
  listUnprocessed(sender: string, afterEpochSec: number): Promise<string[]>;
  get(id: string): Promise<InMessage>;
  send(m: OutMail): Promise<{ id: string; threadId: string }>;
  markProcessed(id: string): Promise<void>;
}

const LABEL = "anchorline-processed";
const b64u = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const encSubject = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);

export function buildRaw(from: string, m: OutMail): string {
  const h = [`From: ${from}`, `To: ${m.to}`, ...(m.bcc ? [`Bcc: ${m.bcc}`] : []), `Subject: ${encSubject(m.subject)}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.references ?? m.inReplyTo}`] : []),
    "MIME-Version: 1.0"];
  const b64 = (t: string) => Buffer.from(t, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
  if (!m.html) return b64u(`${[...h, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64"].join("\r\n")}\r\n\r\n${b64(m.text)}`);
  // HTML email with a plain-text copy for mail apps that cannot show HTML.
  const boundary = `anchorline-${Date.now().toString(36)}`;
  const part = (type: string, body: string) => `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(body)}\r\n`;
  return b64u(`${[...h, `Content-Type: multipart/alternative; boundary="${boundary}"`].join("\r\n")}\r\n\r\n${part("text/plain", m.text)}${part("text/html", m.html)}--${boundary}--\r\n`);
}

export class GmailMail implements Mail {
  private client: OAuth2Client; private sender: string; private f: typeof fetch; private labelId: string | null = null;
  constructor(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch) {
    this.client = new OAuth2Client(env.GMAIL_CLIENT_ID, env.GMAIL_CLIENT_SECRET);
    this.client.setCredentials({ refresh_token: env.GMAIL_REFRESH_TOKEN });
    this.sender = env.GMAIL_SENDER!; this.f = f;
  }
  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    let token: string | null | undefined;
    try { token = (await this.client.getAccessToken()).token; }
    catch (e) { const msg = e instanceof Error ? e.message : String(e); if (/invalid_grant/i.test(msg)) throw new InvalidGrant(msg); throw e; }
    const r = await this.f(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) }, cache: "no-store" });
    const t = await r.text();
    if (!r.ok) throw new Error(`Gmail ${r.status}: ${t.slice(0, 200)}`);
    return (t ? JSON.parse(t) : {}) as T;
  }
  private async label(): Promise<string> {
    if (this.labelId) return this.labelId;
    const l = await this.call<{ labels: { id: string; name: string }[] }>("labels");
    const hit = l.labels.find((x) => x.name === LABEL);
    this.labelId = hit?.id ?? (await this.call<{ id: string }>("labels", { method: "POST", body: JSON.stringify({ name: LABEL }) })).id;
    return this.labelId;
  }
  async listUnprocessed(sender: string, after: number) {
    const q = `from:${sender} after:${after} -label:${LABEL}`;
    const r = await this.call<{ messages?: { id: string }[] }>(`messages?q=${encodeURIComponent(q)}&maxResults=20`);
    return (r.messages ?? []).map((m) => m.id);
  }
  async get(id: string): Promise<InMessage> {
    const m = await this.call<{ id: string; threadId: string; internalDate: string; payload: { headers: { name: string; value: string }[]; mimeType: string; body?: { data?: string }; parts?: unknown[] } }>(`messages/${id}?format=full`);
    const hv = (n: string) => m.payload.headers.find((h) => h.name.toLowerCase() === n)?.value ?? "";
    type Part = { mimeType: string; body?: { data?: string }; parts?: Part[] };
    const find = (p: Part): string => { if (p.mimeType === "text/plain" && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8"); for (const c of p.parts ?? []) { const r = find(c); if (r) return r; } return ""; };
    return { id: m.id, threadId: m.threadId, from: hv("from"), subject: hv("subject"), messageId: hv("message-id"), date: new Date(Number(m.internalDate)).toISOString(), body: find(m.payload as Part) };
  }
  async send(m: OutMail) {
    const r = await this.call<{ id: string; threadId: string }>("messages/send", { method: "POST", body: JSON.stringify({ raw: buildRaw(this.sender, m), ...(m.threadId ? { threadId: m.threadId } : {}) }) });
    return r;
  }
  async markProcessed(id: string) { await this.call(`messages/${id}/modify`, { method: "POST", body: JSON.stringify({ addLabelIds: [await this.label()] }) }); }
}

/** Test double: collects sent mail, serves canned inbox messages. */
export class FakeMail implements Mail {
  sent: (OutMail & { id: string })[] = []; inbox: InMessage[] = []; processed = new Set<string>(); failSend = false; failBcc = false; invalidGrant = false; private n = 0;
  async listUnprocessed(sender: string) { if (this.invalidGrant) throw new InvalidGrant("invalid_grant"); return this.inbox.filter((m) => !this.processed.has(m.id) && m.from.toLowerCase().includes(sender.toLowerCase())).map((m) => m.id); }
  async get(id: string) { return this.inbox.find((m) => m.id === id)!; }
  async send(m: OutMail) {
    if (this.invalidGrant) throw new InvalidGrant("invalid_grant");
    if (this.failSend || (this.failBcc && m.bcc)) throw new Error("Gmail 500");
    const id = "sent-" + ++this.n; this.sent.push({ ...m, id }); return { id, threadId: m.threadId ?? "thr-" + id };
  }
  async markProcessed(id: string) { this.processed.add(id); }
}
