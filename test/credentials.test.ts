import { describe, expect, test } from "bun:test";
import { KeychainCredentials, memorySecrets, syncSecrets } from "../daemon/credentials.ts";

describe("provider credentials", () => {
  test("a saved key reads back, is listed without its secret, and deleting it removes it and its listing", async () => {
    const secrets = memorySecrets();
    const store = new KeychainCredentials(secrets);
    await store.modify("openrouter", () => Promise.resolve({ type: "api_key", key: "sk-or-123" }));
    expect(await store.read("openrouter")).toEqual({ type: "api_key", key: "sk-or-123" });
    expect(await store.list()).toEqual([{ providerId: "openrouter", type: "api_key" }]);
    await store.delete("openrouter");
    expect(await store.read("openrouter")).toBeUndefined();
    expect(await store.list()).toEqual([]);
    expect([...secrets.entries.keys()]).toEqual(["providers"]);
  });

  test("two refreshes at once each see the other's result: neither write is lost", async () => {
    const store = new KeychainCredentials(memorySecrets());
    await store.modify("openai-codex", () => Promise.resolve({ type: "oauth", access: "a0", refresh: "r0", expires: 0 }));
    const bump = (tag: string) =>
      store.modify("openai-codex", async (current) => {
        await new Promise((r) => setTimeout(r, 5));
        return {
          ...(current as { type: "oauth"; access: string; refresh: string; expires: number }),
          access: `${(current as { access: string }).access}+${tag}`,
        };
      });
    await Promise.all([bump("a"), bump("b")]);
    expect((await store.read("openai-codex")) as { access: string }).toMatchObject({ access: "a0+a+b" });
  });

  test("a change that returns nothing leaves the credential as it was", async () => {
    const store = new KeychainCredentials(memorySecrets());
    await store.modify("x", () => Promise.resolve({ type: "api_key", key: "k" }));
    expect(await store.modify("x", () => Promise.resolve(undefined))).toEqual({ type: "api_key", key: "k" });
  });

  test("a damaged entry reads as none", async () => {
    const secrets = memorySecrets();
    secrets.entries.set("provider:x", "{not json");
    expect(await new KeychainCredentials(secrets).read("x")).toBeUndefined();
  });
});

describe("the keychain's index", () => {
  test("providers saved at the same moment are all listed", async () => {
    const secrets = memorySecrets();
    const slow = {
      ...secrets,
      get: async (a: string) => (await new Promise((r) => setTimeout(r, 5)), secrets.get(a)),
      set: async (a: string, v: string) => (await new Promise((r) => setTimeout(r, 5)), secrets.set(a, v)),
    };
    const store = new KeychainCredentials(slow);
    await Promise.all(["a", "b", "c", "d"].map((p) => store.modify(p, () => Promise.resolve({ type: "api_key", key: p }))));
    expect((await store.list()).map((c) => c.providerId).sort()).toEqual(["a", "b", "c", "d"]);
    await Promise.all(["a", "c"].map((p) => store.delete(p)));
    expect((await store.list()).map((c) => c.providerId).sort()).toEqual(["b", "d"]);
  });

  test("synchronous keyring throws reject as promises instead of throwing synchronously", async () => {
    let deleteCalls = 0;
    const backend = syncSecrets(() => ({
      getPassword: () => {
        throw new Error("keychain is locked");
      },
      setPassword: () => {
        throw new Error("keychain is locked");
      },
      deletePassword: () => {
        deleteCalls += 1;
        throw new Error("keychain is locked");
      },
    }));
    await expect(backend.get("a")).rejects.toThrow("keychain is locked");
    await expect(backend.set("a", "v")).rejects.toThrow("keychain is locked");
    expect(deleteCalls).toBe(0);
    await expect(backend.delete("a")).rejects.toThrow("keychain is locked");
  });

  test("a duplicate keychain item on set is deleted and recreated", async () => {
    const stale = new Map<string, string>([
      ["account:gmail:ada@acme.com", "old-token"],
      ["accounts", "[]"],
    ]);
    const written = new Map<string, string>();
    const backend = syncSecrets((account) => ({
      getPassword: () => written.get(account) ?? null,
      setPassword: (value) => {
        if (stale.has(account)) {
          if (account === "accounts") {
            const err = Object.assign(new Error("Platform failure: Das angegebene Objekt ist bereits im Schlüsselbund vorhanden."), {
              code: "PlatformFailure",
            });
            throw err;
          }
          throw new Error("Platform failure: The specified item already exists in the keychain.");
        }
        written.set(account, value);
      },
      deletePassword: () => stale.delete(account),
    }));

    await backend.set("account:gmail:ada@acme.com", "new-token");
    await backend.set("accounts", '["gmail:ada@acme.com"]');
    expect(await backend.get("account:gmail:ada@acme.com")).toBe("new-token");
    expect(await backend.get("accounts")).toBe('["gmail:ada@acme.com"]');
  });

  test("a platform failure with nothing to delete, or a failing delete, surfaces the original error without retrying", async () => {
    let setCalls = 0;
    const missing = syncSecrets(() => ({
      getPassword: () => null,
      setPassword: () => {
        setCalls += 1;
        throw Object.assign(new Error("Platform failure: User canceled the operation."), { code: "PlatformFailure" });
      },
      deletePassword: () => false,
    }));
    await expect(missing.set("a", "v")).rejects.toThrow("User canceled the operation.");
    expect(setCalls).toBe(1);

    const lockedDelete = syncSecrets(() => ({
      getPassword: () => null,
      setPassword: () => {
        throw Object.assign(new Error("Platform failure: User interaction is not allowed."), { code: "PlatformFailure" });
      },
      deletePassword: () => {
        throw new Error("delete failed");
      },
    }));
    await expect(lockedDelete.set("a", "v")).rejects.toThrow("User interaction is not allowed.");
  });
});
