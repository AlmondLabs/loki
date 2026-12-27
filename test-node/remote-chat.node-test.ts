import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatSummary } from "../core/frame-types.ts";
import { memorySecrets } from "../daemon/credentials.ts";
import { createBridge } from "../mod/bridge.ts";
import { ChatRouter } from "../mod/chat-router.ts";
import { ChatDirectory } from "../mod/chat-directory.ts";
import { DeviceStore } from "../mod/devices.ts";
import { reply, type FrameHandlers } from "../mod/frames/context.ts";
import { peersFrames } from "../mod/frames/peers.ts";
import { LanListener } from "../mod/lan.ts";
import { PairingCodes } from "../mod/pairing.ts";
import { PeerLink } from "../mod/peer-link.ts";
import { PEER_PROTOCOL, PeerKeys, PeerStore, Peers, mintPeerToken } from "../mod/peers.ts";
import { RemoteChats } from "../mod/remote-chats.ts";
import type { Client } from "../mod/server.ts";

const FAR = "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NEAR = "22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const IRA = "agent-local-33333333-3333-4333-8333-333333333333";
const CONV = "local-conv-44444444-4444-4444-8444-444444444444";

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

async function until(check: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function client(deviceId?: string): Client & { sent: Array<Record<string, unknown>> } {
  const sent: Array<Record<string, unknown>> = [];
  return { scope: CONV, sent, ...(deviceId ? { deviceId } : {}), send: (m) => sent.push(m as Record<string, unknown>) };
}

const IRA_DESK: ChatSummary = {
  scope: CONV,
  title: "plan the week",
  status: "live",
  agent_name: "Ira",
  agent_id: IRA,
  model: null,
  reasoning_effort: null,
  conversation_id: CONV,
  active: false,
  last_active: null,
};

const GONE = "local-conv-55555555-5555-4555-8555-555555555555";
const THIRD = "33333333-cccc-4ccc-8ccc-cccccccccccc";

async function macs() {
  const root = mkdtempSync(join(tmpdir(), "loki-remote-chat-"));
  const farUploads = join(root, "far-uploads");
  const nearUploads = join(root, "near-uploads");
  const port = await freePort();
  const token = mintPeerToken();
  const reached: Array<Record<string, unknown>> = [];
  let lan: LanListener | null = null;
  const store = new PeerStore(join(root, "far-peers.json"));
  store.add({ mac_id: NEAR, name: "MacBook", host: "near:41415", build: null, protocol: PEER_PROTOCOL }, token);
  const farPeers = new Peers({
    store,
    keys: new PeerKeys(memorySecrets()),
    codes: new PairingCodes(),
    me: () => ({ mac_id: FAR, name: "Mac mini", host: `127.0.0.1:${port}`, build: null, protocol: PEER_PROTOCOL }),
  });
  const farChat: FrameHandlers = {
    chat_send: (p, ctx) => {
      reached.push({ type: "chat_send", ...p });
      ctx.broadcast({ type: "chat_event", agent_id: p.agent_id, conversation_id: p.conversation_id, events: [] });
      return reply({ accepted: true });
    },
    chat_approve: (p) => (reached.push({ type: "chat_approve", ...p }), reply({ accepted: true })),
    history_get: (p) => reply({ agent_id: p.agent_id, conversation_id: p.conversation_id, messages: [], more: false, start: 0, widget_log: [] }),
  };
  const farBridge = createBridge({
    modules: [
      farChat,
      peersFrames({
        peers: {
          view: () => ({ me: { mac_id: FAR, name: "Mac mini", host: null }, peers: [] }),
          begin: () => Promise.resolve({ code: "x", host: null, expires_at: "" }),
          join: () => Promise.reject(new Error("no")),
          forget: () => Promise.resolve(false),
          hello: () => farPeers.hello(),
          agents: () => ({ agents: [], tombstones: [] }),
          chats: () => ({ chats: [IRA_DESK], flow: [] }),
          state: () => ({ marks: {}, pins: {}, labels: {}, learn: {}, mcp: {}, mods: {} }),
          memory: (agentId) => Promise.resolve({ agent_id: agentId, bundle: null }),
          moves: {
            candidates: () => Promise.resolve([]),
            export: () => Promise.resolve({ chat: null, busy: false, widgets: {} }),
            moved: () => Promise.resolve(),
            take: () => Promise.resolve({ moved: false, busy: false }),
            keepHere: () => null,
            offer: (to, agentId, conversationId) => (
              reached.push({ type: "chat_move", to, agent_id: agentId, conversation_id: conversationId }),
              Promise.resolve(null)
            ),
          },
        },
      }),
    ],
    broadcast: (msg) => lan?.broadcast(msg),
    route: {
      target: () => null,
      redirect: (msg) => (msg.conversation_id === GONE ? { message: "this chat moved to the third Mac", moved_to: THIRD } : null),
      forward: () => Promise.resolve({ ok: false as const, message: "the far Mac sends nothing on" }),
    },
  });
  lan = new LanListener({
    port,
    stateFile: join(root, "lan.json"),
    devices: new DeviceStore(join(root, "devices.json")),
    codes: new PairingCodes(),
    handlers: farBridge,
    appDist: null,
    uploads: farUploads,
    peers: farPeers,
    via: () => "tailscale",
  });
  await lan.setPeersNeeded(true);

  const heard: Array<{ msg: Record<string, unknown>; scope?: string }> = [];
  const nearStore = new PeerStore(join(root, "near-peers.json"));
  nearStore.add({ mac_id: FAR, name: "Mac mini", host: `127.0.0.1:${port}`, build: null, protocol: PEER_PROTOCOL }, mintPeerToken());
  const nearKeys = new PeerKeys(memorySecrets());
  await nearKeys.set(FAR, token);
  const nearPeers = new Peers({
    store: nearStore,
    keys: nearKeys,
    codes: new PairingCodes(),
    me: () => ({ mac_id: NEAR, name: "MacBook", host: "near:41415", build: null, protocol: PEER_PROTOCOL }),
  });
  const holder: { router: ChatRouter | null } = { router: null };
  const link = new PeerLink({
    macId: FAR,
    url: () => `ws://127.0.0.1:${port}/ws`,
    token: () => Promise.resolve(token),
    protocol: PEER_PROTOCOL,
    onPush: (f) => {
      const relay = holder.router?.relay(FAR, f);
      if (relay) heard.push({ msg: f, ...(relay.scope ? { scope: relay.scope } : {}) });
    },
    minBackoffMs: 20,
  });
  const directory = new ChatDirectory({
    here: NEAR,
    holds: () => false,
    macs: () => [FAR],
    reachable: () => link.status === "reachable",
    ask: () => Promise.resolve({ held: false, moved_to: null }),
    tell: () => {},
  });
  const remote = new RemoteChats({
    link: () => link,
    name: () => "Mac mini",
    onChange: () => {},
    onListed: (mac, scopes) => directory.heard(mac, { kind: "holds", scopes }),
    debounceMs: 5,
  });
  const router = new ChatRouter({
    directory,
    link: (id) => (id === FAR ? link : null),
    name: () => "Mac mini",
    uploadsDir: nearUploads,
    upload: (id, file) => nearPeers.upload(id, file),
  });
  holder.router = router;
  const near = createBridge({ modules: [], broadcast: () => {}, route: router });
  link.start();
  await until(() => link.status === "reachable");
  await remote.refresh(FAR);
  return {
    root,
    farUploads,
    nearUploads,
    reached,
    heard,
    near,
    lan,
    link,
    remote,
    directory,
    done: async () => {
      link.stop();
      await lan.stop();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("a message to a chat on the far Mac runs there, its answer comes back, and so do its events", async () => {
  const m = await macs();
  try {
    const tab = client();
    m.near.onMessage(tab, { type: "chat_send", request_id: "r1", agent_id: IRA, conversation_id: CONV, text: "hello" });
    await until(() => tab.sent.length > 0);
    expect(tab.sent[0]).toEqual({ type: "chat_accepted", accepted: true, request_id: "r1" });
    expect(m.reached[0]?.text).toBe("hello");
    await until(() => m.heard.some((h) => h.msg.type === "chat_event"));
    expect(m.heard.find((h) => h.msg.type === "chat_event")?.msg.conversation_id).toBe(CONV);
  } finally {
    await m.done();
  }
});

test("history and an approval reach the far Mac, from a tab and from a phone", async () => {
  const m = await macs();
  try {
    const tab = client();
    m.near.onMessage(tab, { type: "history_get", request_id: "h", agent_id: IRA, conversation_id: CONV });
    await until(() => tab.sent.length > 0);
    expect(tab.sent[0].type).toBe("history");
    expect(tab.sent[0].request_id).toBe("h");
    const phone = client("phone-1");
    m.near.onMessage(phone, { type: "chat_approve", request_id: "a", agent_id: IRA, conversation_id: CONV, approval_id: "ap1", allow: true });
    await until(() => phone.sent.length > 0);
    expect(phone.sent[0]).toEqual({ type: "chat_accepted", accepted: true, request_id: "a" });
    expect(m.reached.find((r) => r.type === "chat_approve")?.approval_id).toBe("ap1");
  } finally {
    await m.done();
  }
});

test("moving a chat from a tab here reaches the Mac it lives on, which offers it to the Mac named", async () => {
  const m = await macs();
  try {
    const tab = client();
    m.near.onMessage(tab, { type: "chat_move", request_id: "mv", agent_id: IRA, conversation_id: CONV, to: NEAR });
    await until(() => tab.sent.length > 0);
    expect(tab.sent[0]).toEqual({ type: "chat_done", request_id: "mv" });
    expect(m.reached.find((r) => r.type === "chat_move")).toEqual({ type: "chat_move", to: NEAR, agent_id: IRA, conversation_id: CONV });
  } finally {
    await m.done();
  }
});

test("a chat that left the far Mac is redirected over the wire: this Mac learns where it went and sends there", async () => {
  const m = await macs();
  try {
    m.directory.heard(FAR, { kind: "holds", scopes: [GONE] });
    const tab = client();
    m.near.onMessage(tab, { type: "history_get", request_id: "h", agent_id: IRA, conversation_id: GONE });
    await until(() => tab.sent.length > 0);
    expect(m.directory.peek({ agent_id: IRA, conversation_id: GONE })).toEqual({ at: "mac", mac: THIRD, reachable: true });
    expect(tab.sent[0].type).toBe("error");
    expect(String(tab.sent[0].message)).toMatch(/waiting for/);
  } finally {
    await m.done();
  }
});

test("a phone's frame the phone may not send is refused on its own Mac and never reaches the far Mac", async () => {
  const m = await macs();
  try {
    const phone = client("phone-1");
    m.near.onMessage(phone, { type: "gesture", gesture: { id: `${CONV}/w`, kind: "focus" } });
    expect(String(phone.sent[0]?.message)).toMatch(/not available on the phone/);
    expect(m.reached).toEqual([]);
  } finally {
    await m.done();
  }
});

test("a malformed frame is answered here, and a chat whose Mac is out of reach says it waits for it", async () => {
  const m = await macs();
  try {
    const tab = client();
    m.near.onMessage(tab, { type: "chat_send", request_id: "bad", agent_id: IRA, conversation_id: CONV });
    await until(() => tab.sent.length > 0);
    expect(tab.sent[0].type).toBe("error");
    expect(m.reached).toEqual([]);
    await m.lan.stop();
    await until(() => m.link.status !== "reachable");
    m.near.onMessage(tab, { type: "chat_send", request_id: "r2", agent_id: IRA, conversation_id: CONV, text: "hi" });
    await until(() => tab.sent.length > 1);
    expect(tab.sent[1]).toEqual({ type: "error", request_id: "r2", message: "waiting for Mac mini: this chat lives there" });
    expect(m.reached).toEqual([]);
  } finally {
    await m.done();
  }
});

test("a file attached here goes to the far Mac first, and the message names it where it now is", async () => {
  const m = await macs();
  try {
    mkdirSync(join(m.nearUploads, "2026-10-18"), { recursive: true });
    const local = join(m.nearUploads, "2026-10-18", "notes.txt");
    writeFileSync(local, "the notes");
    const tab = client();
    const text = `see this <attachment kind="file" local_path="${local}" name="notes.txt" mime_type="text/plain" size_bytes="9" />`;
    m.near.onMessage(tab, { type: "chat_send", request_id: "f", agent_id: IRA, conversation_id: CONV, text });
    await until(() => tab.sent.length > 0);
    expect(tab.sent[0].type).toBe("chat_accepted");
    const there = /local_path="([^"]*)"/.exec(String(m.reached[0]?.text))?.[1] ?? "";
    expect(there.startsWith(m.farUploads), there).toBe(true);
    expect(existsSync(there)).toBe(true);
    expect(readFileSync(there, "utf8")).toBe("the notes");
  } finally {
    await m.done();
  }
});
