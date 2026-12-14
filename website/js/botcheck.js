// The check that someone using the account or comment form is a person, not a
// bot: Cloudflare Turnstile (see functions/_lib/turnstile.js). It is on only
// when the site's settings switch it on (GET /api/auth/check gives the key),
// and Cloudflare's script is loaded only once such a form is on screen, so the
// rest of the site never contacts challenges.cloudflare.com.
//
//   const check = createBotCheck("account");   // the action the server expects
//   form.append(check.el);
//   body.turnstile = await check.token();      // undefined when the check is off
//   check.reset();                             // after every attempt: tokens are single-use

import { el } from "./util.js";

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=soundscapeBotCheckLoaded";
const WAIT_MS = 20000;

let keyRequest;
let scriptRequest;

// the site key (the check is on), null (it is off), or undefined: the site
// couldn't be asked just now (offline, a server error), so ask again next time
function siteKey() {
  if (!keyRequest) {
    keyRequest = fetch("/api/auth/check", { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((c) => c.site_key || null)
      .catch(() => {
        keyRequest = undefined;
        return undefined;
      });
  }
  return keyRequest;
}

function loadScript() {
  if (!scriptRequest) {
    scriptRequest = new Promise((resolve, reject) => {
      window.soundscapeBotCheckLoaded = () => resolve(window.turnstile);
      const script = el("script", { src: SCRIPT, async: true });
      script.addEventListener("error", () => {
        scriptRequest = undefined;
        script.remove();
        reject(new Error("The check that you're not a robot could not be loaded. Try again."));
      });
      document.head.append(script);
    });
  }
  return scriptRequest;
}

export function createBotCheck(action) {
  const box = el("div", { class: "bot-check-widget" });
  const note = el("p", { class: "muted bot-check-note", hidden: true },
    "Cloudflare Turnstile checks this form for bots.");
  const root = el("div", { class: "bot-check" }, box, note);
  let turnstile = null;
  let widget = null;
  let current = "";
  let waiting = [];
  let failure = null;

  const settle = () => {
    for (const w of waiting) w();
    waiting = [];
  };

  // true: the widget is on the form; false: no check; "again": it couldn't be
  // set up (the key or Cloudflare's script didn't load), so token() tries again
  const setup = async () => {
    const key = await siteKey();
    if (key === undefined) return "again";
    if (!key) return false;
    note.hidden = false;
    try {
      turnstile = await loadScript();
    } catch (error) {
      failure = error;
      return "again";
    }
    widget = turnstile.render(box, {
      sitekey: key,
      action,
      theme: "light",
      size: "flexible",
      appearance: "interaction-only", // shown only if Cloudflare needs a click
      "refresh-expired": "auto",
      callback: (token) => {
        current = token;
        failure = null;
        settle();
      },
      "expired-callback": () => {
        current = "";
      },
      "error-callback": () => {
        current = "";
        failure = new Error("The check that you're not a robot did not work. Reload the page and try again.");
        settle();
        return true; // handled here
      },
    });
    return true;
  };
  let ready = setup();

  return {
    el: root,
    // the token to send, waiting for the widget if it is still working; undefined when the check is off
    async token() {
      let state = await ready;
      if (state === "again") {
        failure = null;
        ready = setup();
        state = await ready;
      }
      if (state === "again") {
        throw failure || new Error("The check that you're not a robot could not start. Check your connection and try again.");
      }
      if (!state) return undefined;
      if (failure) throw failure;
      if (!current) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, WAIT_MS);
          waiting.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      if (failure) throw failure;
      if (!current) throw new Error("Please complete the check that you're not a robot, then try again.");
      return current;
    },
    reset() {
      current = "";
      if (turnstile && widget !== null) turnstile.reset(widget);
    },
    remove() {
      if (turnstile && widget !== null) turnstile.remove(widget);
      widget = null;
    },
  };
}
