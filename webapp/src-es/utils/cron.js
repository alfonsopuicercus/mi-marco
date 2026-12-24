// Both panels use the same firmware rule parser and time calculations.
import { parseField, parseCron, isValidCron } from "../../src/utils/cron.js";
export {
  ELAPSED_MINUTES,
  parseCron,
  isValidCron,
  nextRuns,
  nextRunsByRule,
  sourceConflict,
} from "../../src/utils/cron.js";

// ----------------------------------------------------------------------------
// Structured builder model  <->  cron strings
//
// A "card" is one friendly rule editor, one schedule on the frame (#180).
// days + mode compile to one or more cron strings (specific-times with
// differing minutes split into several).
// ----------------------------------------------------------------------------

export const DAY_LABELS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

// A fresh schedule id: 8 lowercase hex digits, as the frame assigns them
export function newScheduleId() {
  const v = new Uint32Array(1);
  crypto.getRandomValues(v);
  return v[0].toString(16).padStart(8, "0");
}

// Where a schedule's pictures come from (#180), as rotate_schedules names it
export const SCHEDULE_SETTINGS = {
  source: "storage", // "storage" | "url"
  order: "random", // "random" | "sequential"
  url: "",
  access_token: "",
  http_header_key: "",
  http_header_value: "",
  save_downloaded_images: false,
  manage_config: false, // the URL's server may change the frame's settings
};

// A new schedule, with `settings` (another schedule's, say) over the defaults
export function newCard(settings = {}) {
  const own = {};
  for (const key of Object.keys(SCHEDULE_SETTINGS)) {
    own[key] = settings[key] ?? SCHEDULE_SETTINGS[key];
  }
  return {
    id: newScheduleId(),
    days: "everyday", // "everyday" | "weekdays" | "weekends" | number[]
    mode: "interval", // "interval" | "times" | "elapsed"
    elapsedMinutes: 45,
    anchor: Math.floor(Date.now() / 1000),
    every: 12,
    unit: "hours", // "hours" | "minutes"
    fromHour: 0,
    toHour: 23,
    times: ["08:00"],
    raw: null, // advanced override: a rule per line (or separated by ';')
    ...own,
  };
}

function daysToCron(days) {
  if (days === "everyday") return "*";
  if (days === "weekdays") return "1-5";
  if (days === "weekends") return "0,6";
  if (Array.isArray(days)) {
    if (days.length === 0 || days.length === 7) return "*";
    return [...days].sort((a, b) => a - b).join(",");
  }
  return "*";
}

function hourRange(fromHour, toHour) {
  if (fromHour <= 0 && toHour >= 23) return "*";
  return fromHour === toHour ? `${fromHour}` : `${fromHour}-${toHour}`;
}

// Compile a single card to an array of cron strings.
export function compileCard(card) {
  // Advanced mode owns the card whenever raw is non-null — an emptied field
  // must compile to an (invalid) empty rule, not the hidden builder state.
  if (card.raw !== null) {
    const lines = card.raw
      .split(/[\n;]/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.length ? lines : [""];
  }
  if (card.mode === "elapsed") return [`@every ${card.elapsedMinutes} ${card.anchor}`];
  const dow = daysToCron(card.days);

  if (card.mode === "interval") {
    if (card.unit === "minutes") {
      const min = card.every > 1 ? `*/${card.every}` : "*";
      return [`${min} ${hourRange(card.fromHour, card.toHour)} ${dow}`];
    }
    // hours — always emit an explicit "a-b/n" range with a step: a bare
    // "8/2" means "8 through 23 step 2" to cron, not the single hour 8.
    const hr =
      card.fromHour <= 0 && card.toHour >= 23
        ? card.every > 1
          ? `*/${card.every}`
          : "*"
        : `${card.fromHour}-${card.toHour}/${card.every}`;
    return [`0 ${hr} ${dow}`];
  }

  // specific times: group hours by minute
  const byMinute = new Map();
  for (const t of card.times) {
    const [h, m] = t.split(":").map(Number);
    // Guard against cleared/half-typed time inputs ("" or "12" leave m
    // undefined, and Number.isNaN(undefined) is false).
    if (!Number.isInteger(h) || !Number.isInteger(m)) continue;
    if (h < 0 || h > 23 || m < 0 || m > 59) continue;
    if (!byMinute.has(m)) byMinute.set(m, []);
    byMinute.get(m).push(h);
  }
  const rules = [];
  for (const [m, hours] of byMinute) {
    const uniq = [...new Set(hours)].sort((a, b) => a - b);
    rules.push(`${m} ${uniq.join(",")} ${dow}`);
  }
  return rules.length ? rules : [`0 * ${dow}`];
}

// Compile all cards to the flat cron-rule array sent to the device.
export function compileCards(cards) {
  return cards.flatMap(compileCard);
}

// The schedules sent to the frame as rotate_schedules
// The schedules as the frame takes them, keys in its order
export function schedulesFromCards(cards) {
  return cards.map((card) => {
    const out = { id: card.id || "", cron: compileCard(card) };
    for (const key of Object.keys(SCHEDULE_SETTINGS)) {
      out[key] = card[key] ?? SCHEDULE_SETTINGS[key];
    }
    return out;
  });
}

// Each compiled rule's source in step with compileCards: "storage" or
// "url <its URL>"
export function compileCardSourceKeys(cards) {
  return cards.flatMap((card) => {
    const key = card.source === "url" ? `url ${(card.url || "").trim()}` : "storage";
    return compileCard(card).map(() => key);
  });
}

// ----------------------------------------------------------------------------
// cron string -> structured card (best-effort, for loading saved config)
// ----------------------------------------------------------------------------

function cronDowToDays(field) {
  if (field === "*") return "everyday";
  if (field === "1-5") return "weekdays";
  if (field === "0,6" || field === "6,0") return "weekends";
  const set = parseField(field, 0, 7, true);
  if (!set) return "everyday";
  if (set.size === 7) return "everyday";
  return [...set].sort((a, b) => a - b);
}

// Convert a single stored cron expression into a builder card. Falls back to
// raw (advanced) mode when the expression doesn't map to a friendly shape.
export function cardFromCron(expr) {
  const card = newCard();
  const fields = expr.trim().split(/\s+/);
  const rule = parseCron(expr);
  if (rule?.elapsedMinutes) return { ...card, mode: "elapsed", ...rule };
  if (fields.length !== 3 || !rule) {
    card.raw = expr.trim();
    return card;
  }
  const [minF, hourF, dowF] = fields;
  card.days = cronDowToDays(dowF);

  const stepMin = minF.match(/^\*\/(\d+)$/);
  const stepHour = hourF.match(/^(?:\*|(\d+)-(\d+))\/(\d+)$/);
  const rangeHour = hourF.match(/^(\d+)-(\d+)$/);

  // Minutes interval: "*/n" (or plain "*" = every minute) with an hour window
  if ((stepMin || minF === "*") && (hourF === "*" || rangeHour)) {
    card.mode = "interval";
    card.unit = "minutes";
    card.every = stepMin ? parseInt(stepMin[1], 10) : 1;
    if (rangeHour) {
      card.fromHour = parseInt(rangeHour[1], 10);
      card.toHour = parseInt(rangeHour[2], 10);
    } else {
      card.fromHour = 0;
      card.toHour = 23;
    }
    return card;
  }

  // Hours interval: "0 * *" (hourly), "0 */n *", "0 a-b/n *" or "0 a-b *"
  if (minF === "0" && (hourF === "*" || stepHour || rangeHour)) {
    card.mode = "interval";
    card.unit = "hours";
    if (stepHour) {
      card.every = parseInt(stepHour[3], 10);
      card.fromHour = stepHour[1] !== undefined ? parseInt(stepHour[1], 10) : 0;
      card.toHour = stepHour[2] !== undefined ? parseInt(stepHour[2], 10) : 23;
    } else {
      card.every = 1;
      if (rangeHour) {
        card.fromHour = parseInt(rangeHour[1], 10);
        card.toHour = parseInt(rangeHour[2], 10);
      } else {
        card.fromHour = 0;
        card.toHour = 23;
      }
    }
    return card;
  }

  if (/^\d+$/.test(minF) && /^[\d,]+$/.test(hourF)) {
    card.mode = "times";
    const m = minF.padStart(2, "0");
    card.times = hourF
      .split(",")
      .map((h) => `${h.padStart(2, "0")}:${m}`)
      .sort();
    return card;
  }

  card.raw = expr.trim();
  return card;
}

// One schedule's rules as a card: a builder card when they come from one
// (times with different minutes), else advanced with a rule per line
export function cardFromRules(rules) {
  if (rules.length <= 1) return cardFromCron(rules[0] || "0 */12 *");
  const cards = rules.map(cardFromCron);
  const days = JSON.stringify(cards[0].days);
  if (cards.every((c) => c.raw === null && c.mode === "times" && JSON.stringify(c.days) === days)) {
    const merged = { ...cards[0], times: cards.flatMap((c) => c.times).sort() };
    // Merged times may make a rule too long for the frame
    if (compileCard(merged).every(isValidCron)) return merged;
  }
  return { ...cards[0], raw: rules.join("\n") };
}

// A card per schedule, with its id and settings
export function cardsFromSchedules(schedules) {
  if (!schedules || !schedules.length) return [newCard()];
  const cards = schedules.map((s) => {
    const card = cardFromRules(s.cron || []);
    for (const key of Object.keys(SCHEDULE_SETTINGS)) {
      card[key] = s[key] ?? SCHEDULE_SETTINGS[key];
    }
    card.id = s.id || "";
    return card;
  });
  // Shown as the frame decides it: on only if every URL schedule on the server is
  for (const card of cards) {
    const server = serverOf(card.url);
    const fetching = cards.filter((c) => c.source === "url" && serverOf(c.url) === server);
    if (server && fetching.length) card.manage_config = fetching.every((c) => c.manage_config);
  }
  return cards;
}

// url_same_server(): scheme, host and port; "" for no URL
export const serverOf = (url) =>
  (/^[a-z]+:\/\/[^/?#]*/i.exec((url || "").trim())?.[0] || "").toLowerCase();

// manage_config belongs to a server: `card`'s applies to every card on it
export function shareManageConfig(cards, card) {
  const server = serverOf(card.url);
  if (!server) return;
  for (const c of cards) {
    if (serverOf(c.url) === server) c.manage_config = card.manage_config;
  }
}

// ----------------------------------------------------------------------------
// Human-readable summary (from structured state — no reverse parsing)
// ----------------------------------------------------------------------------

function daysLabel(days) {
  if (days === "everyday") return "todos los días";
  if (days === "weekdays") return "de lunes a viernes";
  if (days === "weekends") return "los fines de semana";
  if (Array.isArray(days)) {
    if (days.length === 0 || days.length === 7) return "todos los días";
    return days
      .slice()
      .sort((a, b) => a - b)
      .map((d) => DAY_LABELS[d])
      .join(", ");
  }
  return "todos los días";
}

function hour24(h) {
  return String(h).padStart(2, "0") + ":00";
}
export function durationLabel(minutes) {
  if (minutes === 60) return "1 hora";
  return minutes < 60 ? `${minutes} minutos` : `${minutes / 60} horas`;
}
export function describeCard(card) {
  if (card.raw) return "Horario personalizado · " + compileCard(card).join(" / ");
  if (card.mode === "elapsed") return `Cada ${durationLabel(card.elapsedMinutes)} · intervalo fijo`;
  const days = daysLabel(card.days);
  if (card.mode === "interval") {
    const unit = card.unit === "hours" ? "hora" : "minuto";
    const interval = card.every === 1 ? unit : card.every + " " + unit + "s";
    const limits =
      card.fromHour <= 0 && card.toHour >= 23
        ? ""
        : " de " + hour24(card.fromHour) + " a " + hour24(card.toHour);
    return "Cada " + interval + limits + ", " + days;
  }
  return "A las " + card.times.join(", ") + ", " + days;
}
