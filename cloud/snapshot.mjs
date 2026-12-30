import { defaults } from "./settings.mjs";

// A bounded manifest for the local fallback. No photo, path, credential,
// destination or device configuration travels on this channel.
export async function snapshot(db) {
  const state = await db
    .prepare("SELECT config,tag,confirmed,due FROM frame WHERE id=1")
    .first();
  const cfg = state.config ? JSON.parse(state.config) : defaults();
  const at = cfg.auto_rotate && state.due ? state.due : 0;
  const list = at
    ? (
        await db
          .prepare(
            "SELECT substr(p.tag,2,16) AS hash FROM photos p JOIN albums a ON p.album=a.name WHERE a.enabled=1 ORDER BY a.rowid,p.id LIMIT 48",
          )
          .all()
      ).results
        .map((p) => p.hash)
        .join("")
    : "";
  return JSON.stringify({
    tag: state.tag?.slice(1, -1) || "",
    pending: !!state.tag && !state.confirmed,
    at,
    rule: at ? cfg.rotate_schedules[0].cron[0] : "",
    seq: cfg.sd_rotation_mode === "sequential",
    list,
  });
}
