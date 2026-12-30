import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

const NAME = "__Host-marco",
  MAX_AGE = 180 * 86400;
const mac = (env, expires) =>
  createHmac("sha256", env.SESSION_KEY)
    .update(env.FAMILY_CODE)
    .update("\0")
    .update("marco-session-v1." + expires)
    .digest("base64url");
function equal(a, b) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function ready(env) {
  return (
    typeof env.FAMILY_CODE === "string" &&
    env.FAMILY_CODE.length > 0 &&
    typeof env.SESSION_KEY === "string" &&
    env.SESSION_KEY.length >= 40 &&
    env.SESSION_KEY !== env.FRAME_TOKEN &&
    env.SESSION_KEY !== env.FAMILY_CODE &&
    typeof env.FRAME_TOKEN === "string" &&
    env.FRAME_TOKEN.length >= 40 &&
    env.FRAME_TOKEN !== env.FAMILY_CODE
  );
}
export function frameAuth(request, env) {
  return equal(
    request.headers.get("authorization") || "",
    "Bearer " + env.FRAME_TOKEN,
  );
}
export function signedIn(request, env) {
  const c = (request.headers.get("cookie") || "")
    .split(/;\s*/)
    .find((x) => x.startsWith(NAME + "="));
  if (!c) return false;
  const [expires, signature] = c.slice(NAME.length + 1).split(".");
  return (
    /^\d{10}$/.test(expires) &&
    Number(expires) > Date.now() / 1000 &&
    equal(signature || "", mac(env, expires))
  );
}
export function loginForm(error = false) {
  return new Response(
    '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Mi marco"><meta name="theme-color" content="#fcf8f1"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><title>Mi marco</title>' +
      "<style>*{box-sizing:border-box}body{margin:0;color:#1a1918;background:#fcf8f1;font:17px/1.45 -apple-system,BlinkMacSystemFont,Arial,sans-serif}main{max-width:400px;margin:12vh auto 0;padding:24px}img{border-radius:17px}h1{font:bold 42px Georgia,serif;margin:12px 0 32px}label{font-weight:600}input,button{display:block;width:100%;margin:8px 0 18px;font:inherit;border-radius:12px;padding:14px}input{background:#fff;color:#1a1918;border:1px solid #a79885}button{background:#00534b;color:white;border:0;font-weight:600}p{color:#655e54;font-size:15px}p[role=alert]{color:#a03923}</style>" +
      '<main><img width="74" height="74" alt="" src="/apple-touch-icon.png"><h1>Mi marco</h1><form action="/login" method="post"><input hidden autocomplete="username" value="Mi marco" name="user"><label for="key">Contraseña</label><input id="key" name="code" required maxlength="128" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false">' +
      (error
        ? '<p role="alert">La contraseña no es correcta. Vuelve a intentarlo.</p>'
        : "") +
      "<button>Entrar</button></form><p>En tu teléfono puedes guardar la contraseña para la próxima vez.</p></main></html>",
    {
      status: error ? 401 : 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    },
  );
}
export async function login(request, env) {
  const expires = Math.floor(Date.now() / 1000) + MAX_AGE,
    clear = new URL(request.url).pathname === "/logout";
  if (!clear) {
    const key = request.headers.get("CF-Connecting-IP") || "unknown";
    const limit = await env.SIGNIN_LIMIT.limit({ key });
    if (!limit.success) {
      const res = loginForm();
      return new Response(
        (await res.text()).replace(
          "<button>",
          '<p role="alert">Espera un minuto antes de volver a intentarlo.</p><button>',
        ),
        {
          status: 429,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Retry-After": "60",
          },
        },
      );
    }
    if (
      !request.headers
        .get("content-type")
        ?.startsWith("application/x-www-form-urlencoded") ||
      Number(request.headers.get("content-length") || 0) > 1024
    )
      return loginForm(true);
    const form = await request.formData();
    if (!equal(String(form.get("code") || "").trim(), env.FAMILY_CODE))
      return loginForm(true);
  }
  const cookie = clear ? "" : expires + "." + mac(env, expires);
  return new Response(null, {
    status: 303,
    headers: {
      Location: "/",
      "Set-Cookie":
        NAME +
        "=" +
        cookie +
        "; Path=/; Max-Age=" +
        (clear ? 0 : MAX_AGE) +
        "; Secure; HttpOnly; SameSite=Lax",
    },
  });
}
export function protect(res) {
  const out = new Response(res.body, {
    status: res.status,
    headers: res.headers,
  });
  for (const [key, value] of Object.entries({
    "Cache-Control": "private, no-store, no-transform",
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy":
      "default-src 'self'; base-uri 'none'; frame-ancestors 'self'; object-src 'none'; form-action 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self' blob: data:; font-src 'self' data:",
  }))
    out.headers.set(key, value);
  return out;
}
