import { useEffect, useEffectEvent, useRef, useState } from "react";
import { modBase } from "../workspace/env";
import { CODE_LENGTH, codeFromUrl, deviceName, normalizeCode } from "./model";
import { Button, Field } from "../components";
import { PHONE_ERROR, PHONE_TITLE, PHONE_TYPE } from "./ui";

export interface Me {
  device_id: string;
  name: string;
}

export function Pair({ onPaired }: { onPaired: (me: Me) => void }) {
  const [fromUrl] = useState(() => codeFromUrl(location.href));
  const [code, setCode] = useState(fromUrl ?? "");
  const [busy, setBusy] = useState(fromUrl?.length === CODE_LENGTH);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const redeem = (c: string) =>
    fetch(`${modBase()}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ code: c, name: deviceName(navigator.userAgent, new Date(), navigator.maxTouchPoints) }),
    })
      .then(async (r) => {
        if (r.ok) {
          history.replaceState(null, "", location.pathname);
          onPaired((await r.json()) as Me);
          return;
        }
        if (r.status === 404) setError("That code has expired. Open Preferences › Phone on the Mac for a new one.");
        else setError(`The Mac answered ${r.status}. Try again from Preferences › Phone.`);
      })
      .catch(() => setError("The Mac did not answer. Same Wi‑Fi, and is it awake?"))
      .finally(() => setBusy(false));
  const submit = (c: string) => {
    if (c.length !== CODE_LENGTH || busy) return;
    setBusy(true);
    setError(null);
    return redeem(c);
  };
  const redeemFromUrl = useEffectEvent((c: string) => void redeem(c));
  useEffect(() => {
    if (!fromUrl) inputRef.current?.focus();
    else if (fromUrl.length === CODE_LENGTH) redeemFromUrl(fromUrl);
  }, [fromUrl]);

  const onChange = (raw: string) => {
    const next = normalizeCode(raw);
    setCode(next);
    setError(null);
    if (next.length === CODE_LENGTH) void submit(next);
  };

  return (
    <main
      className="loki-phone loki-phone-shell justify-center overflow-y-auto"
      style={{
        padding:
          "calc(var(--phone-space-6) + var(--phone-safe-top)) calc(var(--phone-space-6) + var(--phone-safe-right)) calc(var(--phone-space-6) + var(--phone-safe-bottom)) calc(var(--phone-space-6) + var(--phone-safe-left))",
      }}
    >
      <div className="grid gap-5 w-full max-w-md mx-auto">
        <div>
          <img src="/mark.png" alt="" aria-hidden className="block rounded-xl bg-loki-bg" width={44} height={44} />
          <h1 className={`${PHONE_TITLE} m-0 mt-4`} style={PHONE_TYPE.large}>
            Pair with the Mac
          </h1>
          <p className="mt-2 mb-0 text-loki-muted" style={PHONE_TYPE.body}>
            Open Preferences › Phone on the Mac and type the six characters it shows. Once is enough for this icon.
          </p>
        </div>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(code);
          }}
        >
          <label htmlFor="pair-code" className="grid gap-2 font-bold text-loki-muted" style={PHONE_TYPE.meta}>
            Pairing code
            <Field
              id="pair-code"
              ref={inputRef}
              size="touch"
              className="w-full box-border min-h-14 font-bold text-center uppercase tabular-nums"
              style={PHONE_TYPE.large}
              value={code}
              onChange={(e) => onChange(e.target.value)}
              disabled={busy}
              inputMode="text"
              autoCapitalize="characters"
              autoCorrect="off"
              autoComplete="one-time-code"
              spellCheck={false}
              maxLength={CODE_LENGTH}
              placeholder="ABC234"
              aria-label="Six-character pairing code"
              aria-invalid={!!error}
            />
          </label>
          {error && (
            <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
              {error}
            </p>
          )}
          <Button
            type="submit"
            size="touch"
            block
            className="justify-center border-phone-affirm bg-phone-affirm text-phone-on-affirm disabled:border-loki-border disabled:bg-loki-hover disabled:text-loki-muted"
            disabled={busy || code.length !== CODE_LENGTH}
          >
            {busy ? "Pairing…" : "Pair"}
          </Button>
        </form>
        <p className="m-0 text-loki-muted" style={PHONE_TYPE.meta}>
          Same Wi‑Fi as the Mac (or its Tailscale address), and the Mac awake. Nothing is installed; this page is served by loki itself.
        </p>
      </div>
    </main>
  );
}
