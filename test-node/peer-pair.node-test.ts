import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket as WsClient } from "ws";
import type { DeviceVia } from "../core/frame-types.ts";
import { memorySecrets } from "../daemon/credentials.ts";
import { DeviceStore } from "../mod/devices.ts";
import { LanListener } from "../mod/lan.ts";
import { PairingCodes } from "../mod/pairing.ts";
import { PEER_PROTOCOL, PeerKeys, PeerStore, Peers } from "../mod/peers.ts";
import type { Client } from "../mod/server.ts";

const DESKTOP = "0123456789abcdef0123456789abcdef";

async function mac(name: string, macId: string, opts: { via?: DeviceVia; protocol?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `loki-peer-${name}-`));
  const devices = new DeviceStore(join(dir, "devices.json"));
  const store = new PeerStore(join(dir, "peers.json"));
  const secrets = memorySecrets();
  const keys = new PeerKeys(secrets);
  const codes = new PairingCodes();
  const phoneCodes = new PairingCodes();
  const sockets: Client[] = [];
  let lan: LanListener | null = null;
  const peers = new Peers({
    store,
    keys,
    codes,
    me: () => ({ mac_id: macId, name, host: `127.0.0.1:${lan?.status().port ?? 0}`, build: "b1", protocol: opts.protocol ?? PEER_PROTOCOL }),
    timeoutMs: 2000,
    onForget: (id) => lan?.closePeer(id),
  });
  lan = new LanListener({
    port: 0,
    stateFile: join(dir, "lan.json"),
    devices,
    codes: phoneCodes,
    handlers: { onConnect: (c) => (sockets.push(c), c.send({ type: "hello", peer: c.peerId ?? null, device: c.deviceId ?? null })), onMessage: () => {} },
    desktopToken: DESKTOP,
    appDist: null,
    peers,
    via: () => opts.via ?? "tailscale",
  });
  await lan.setPeersNeeded(true);
  const host = `127.0.0.1:${lan.status().port}`;
  return {
    name,
    macId,
    host,
    lan,
    store,
    keys,
    secrets,
    codes,
    phoneCodes,
    devices,
    peers,
    sockets,
    done: async () => {
      await lan.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const MACBOOK = "aaaaaaaa-1111-4111-8111-111111111111";
const MINI = "bbbbbbbb-2222-4222-8222-222222222222";

const socket = (url: string, headers: Record<string, string>) =>
  new Promise<string>((resolve) => {
    const ws = new WsClient(url, { headers });
    const t = setTimeout(() => resolve("timeout"), 2000);
    ws.on("error", () => {});
    ws.once("message", (raw) => {
      clearTimeout(t);
      ws.close();
      resolve(`open ${(Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as ArrayBuffer)).toString("utf8")}`);
    });
    ws.once("close", () => {
      clearTimeout(t);
      resolve("closed");
    });
  });

test("a code shown on one Mac and typed on the other pairs them both ways", async () => {
  const book = await mac("MacBook", MACBOOK);
  const mini = await mac("Mac mini", MINI);
  try {
    const { code } = book.codes.mint();
    const peer = await mini.peers.join(book.host, code);
    expect(peer.mac_id).toBe(MACBOOK);
    expect(book.store.list().map((p) => [p.mac_id, p.name, p.outdated])).toEqual([[MINI, "Mac mini", false]]);
    expect(mini.store.list().map((p) => [p.mac_id, p.host])).toEqual([[MACBOOK, book.host]]);
    const bookToken = await book.keys.get(MINI);
    const miniToken = await mini.keys.get(MACBOOK);
    if (!bookToken || !miniToken) throw new Error("expected pair tokens");
    expect(bookToken).not.toBe(miniToken);
    expect(mini.store.verify(bookToken)?.mac_id).toBe(MACBOOK);
    expect(book.store.verify(miniToken)?.mac_id).toBe(MINI);
    expect(await mini.peers.contact(MACBOOK)).toBe("ok");
    expect(await book.peers.contact(MINI)).toBe("ok");
    expect(await socket(`ws://${book.host}/ws?desk=c1`, { authorization: `Bearer ${miniToken}` })).toBe(`open {"type":"hello","peer":"${MINI}","device":null}`);
  } finally {
    await book.done();
    await mini.done();
  }
});

test("a wrong or expired code pairs nothing on either side", async () => {
  const book = await mac("MacBook", MACBOOK);
  const mini = await mac("Mac mini", MINI);
  try {
    await expect(mini.peers.join(book.host, "ZZZZZZ")).rejects.toThrow(/unknown or expired code/);
    expect(book.store.list()).toEqual([]);
    expect(mini.store.list()).toEqual([]);
    expect(mini.secrets.entries.size).toBe(0);
  } finally {
    await book.done();
    await mini.done();
  }
});

test("a Mac pairing over the Wi‑Fi is refused, even with a good code", async () => {
  const book = await mac("MacBook", MACBOOK, { via: "lan" });
  const mini = await mac("Mac mini", MINI);
  try {
    await expect(mini.peers.join(book.host, book.codes.mint().code)).rejects.toThrow(/Macs pair over Tailscale only/);
    expect(book.store.list()).toEqual([]);
  } finally {
    await book.done();
    await mini.done();
  }
});

test("a Mac's token opens no phone route, a phone's opens no Mac route, and the desktop token opens neither", async () => {
  const book = await mac("MacBook", MACBOOK);
  const mini = await mac("Mac mini", MINI);
  try {
    await book.lan.setEnabled(true);
    await mini.peers.join(book.host, book.codes.mint().code);
    const miniToken = await mini.keys.get(MACBOOK);
    expect(miniToken).toBeTruthy();
    const phone = book.devices.mint("phone");
    const me = await fetch(`http://${book.host}/me`, { headers: { authorization: `Bearer ${miniToken}` } });
    expect(me.status).toBe(401);
    const hello = await fetch(`http://${book.host}/peer/hello`, { headers: { authorization: `Bearer ${phone.token}` } });
    expect(hello.status).toBe(401);
    const desktop = await fetch(`http://${book.host}/peer/hello`, { headers: { authorization: `Bearer ${DESKTOP}` } });
    expect(desktop.status).toBe(401);
  } finally {
    await book.done();
    await mini.done();
  }
});

test("forgetting a Mac tells it, and both forget; a Mac told nothing finds out at its next contact", async () => {
  const book = await mac("MacBook", MACBOOK);
  const mini = await mac("Mac mini", MINI);
  try {
    await mini.peers.join(book.host, book.codes.mint().code);
    expect(await book.peers.forget(MINI)).toBe(true);
    expect(book.store.list()).toEqual([]);
    expect(mini.store.list()).toEqual([]);
    expect(await mini.keys.get(MACBOOK)).toBeNull();

    await mini.peers.join(book.host, book.codes.mint().code);
    await mini.lan.stop();
    expect(await book.peers.forget(MINI)).toBe(true);
    expect(mini.store.list().length).toBe(1);
    expect(await mini.peers.contact(MACBOOK)).toBe("unpaired");
    expect(mini.store.list()).toEqual([]);
  } finally {
    await book.done();
    await mini.done();
  }
});

test("the listener stays up for a paired Mac with the phone switch off, and lets no phone in", async () => {
  const book = await mac("MacBook", MACBOOK);
  const mini = await mac("Mac mini", MINI);
  try {
    await book.lan.setEnabled(true);
    const phone = book.devices.mint("phone");
    await mini.peers.join(book.host, book.codes.mint().code);
    await book.lan.setEnabled(false);
    expect(book.lan.status().enabled).toBe(false);
    expect(await mini.peers.contact(MACBOOK)).toBe("ok");
    expect(await socket(`ws://${book.host}/ws?desk=c1`, { authorization: `Bearer ${phone.token}` })).toBe("closed");
    const page = await fetch(`http://${book.host}/`);
    expect(page.status).toBe(404);
  } finally {
    await book.done();
    await mini.done();
  }
});

test("a Mac on another protocol stays paired and is listed as needing an update", async () => {
  const book = await mac("MacBook", MACBOOK);
  const mini = await mac("Mac mini", MINI, { protocol: PEER_PROTOCOL + 1 });
  try {
    await mini.peers.join(book.host, book.codes.mint().code);
    expect(book.store.list().map((p) => p.outdated)).toEqual([true]);
    expect(mini.store.list().map((p) => p.outdated)).toEqual([false]);
  } finally {
    await book.done();
    await mini.done();
  }
});
