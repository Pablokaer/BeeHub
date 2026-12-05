"use client";

import { useEffect, useRef, useState } from "react";
import { CHALLENGE_FIELD, CHALLENGE_ORIGIN, type ChallengeAction } from "@/lib/challenge";
import { useFieldError, useFormResult } from "./ui/form";

/** Messages shown around the widget, in the request's language (the page passes `t.auth.challenge`). */
type ChallengeLabels = { noscript: string; failed: string };

const ENGLISH: ChallengeLabels = {
  noscript: "The security check needs JavaScript. Turn it on and reload the page.",
  failed: "The security check couldn't load. Check your connection or turn off content blockers, then reload the page.",
};

type TurnstileApi = {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${CHALLENGE_ORIGIN}/turnstile/v0/api.js?render=explicit`;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not load")));
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error("Turnstile did not load"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * Cloudflare Turnstile widget for an ActionForm; renders nothing when the challenge is off
 * (no site key). Its token is submitted as the `challenge` field and checked on the server.
 * With `whenAsked`, it appears only once the server has asked for it (repeated failed sign-ins)
 * and then stays. Tokens are single-use, so the widget resets after every submission.
 */
export function BotChallenge({
  siteKey,
  action,
  whenAsked = false,
  labels = ENGLISH,
}: {
  siteKey: string | null;
  action: ChallengeAction;
  whenAsked?: boolean;
  labels?: ChallengeLabels;
}) {
  const error = useFieldError(CHALLENGE_FIELD);
  const result = useFormResult();
  const [asked, setAsked] = useState(false);
  if (whenAsked && error && !asked) setAsked(true);
  const shown = !!siteKey && (!whenAsked || asked || !!error);

  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const [token, setToken] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!shown || !siteKey) return;
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !container.current) return;
        widget.current = api.render(container.current, {
          sitekey: siteKey,
          action,
          theme: "auto",
          size: "flexible",
          "response-field": false,
          callback: (t: string) => setToken(t),
          "expired-callback": () => setToken(""),
          "error-callback": () => setToken(""),
        });
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [shown, siteKey, action]);

  // The server spends the token on every submission: get a fresh one for the next try.
  const lastAt = useRef(result?.at);
  useEffect(() => {
    if (result?.at === lastAt.current) return;
    lastAt.current = result?.at;
    if (widget.current) window.turnstile?.reset(widget.current);
    setToken("");
  }, [result]);

  if (!shown) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <input type="hidden" name={CHALLENGE_FIELD} value={token} />
      <noscript>
        <p className="text-xs text-muted">{labels.noscript}</p>
      </noscript>
      <div ref={container} className="min-h-[65px]" />
      {failed && <p className="text-xs text-muted">{labels.failed}</p>}
      {error && <p className="text-xs font-medium text-danger">{error}</p>}
    </div>
  );
}
