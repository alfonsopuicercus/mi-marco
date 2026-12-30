// The cloud API models only the photo controls. It never imports or forwards
// the frame's network, administrator, or remote-download settings.
const madrid = "CET-1CEST,M3.5.0,M10.5.0/3";
const intervals = [2, 5, 10, 15, 30, 45, 60, 120, 300];

function requireValid(value) {
  if (!value) {
    throw Object.assign(new Error("Horario de fotos no válido."), {
      status: 400,
    });
  }
}

function onlyFields(data, allowed) {
  requireValid(
    data &&
      typeof data === "object" &&
      Object.getPrototypeOf(data) === Object.prototype,
  );
  const fields = Object.keys(data);
  requireValid(fields.length && fields.every((key) => allowed.includes(key)));
}

// Restrict expressions to the two forms issued by Mi marco's Spanish editor.
function parseRule(rule) {
  requireValid(typeof rule === "string" && rule.length <= 31);
  const interval = /^@every (\d{1,3}) (\d{10})$/.exec(rule);
  if (interval) {
    const minutes = Number(interval[1]);
    const anchor = Number(interval[2]);
    requireValid(intervals.includes(minutes) && anchor >= 1577836800);
    return { period: minutes * 60, anchor };
  }
  const daily = /^(\d{1,2}) (\d{1,2}) \*$/.exec(rule);
  requireValid(daily && Number(daily[1]) < 60 && Number(daily[2]) < 24);
  return { hour: Number(daily[2]), minute: Number(daily[1]) };
}

export function defaults() {
  return {
    device_name: "PhotoFrame",
    wifi_mode: "sta",
    display_orientation: "landscape",
    display_rotation_deg: 0,
    timezone: madrid,
    auto_update: false,
    deep_sleep_enabled: false,
    auto_rotate: false,
    rotate_cron: ["0 9 *"],
    rotation_mode: "storage",
    sd_rotation_mode: "random",
    rotate_schedules: [
      { id: "00000000", cron: ["0 9 *"], source: "storage", order: "random" },
    ],
  };
}

export function patchConfig(config, input) {
  onlyFields(input, ["auto_rotate", "timezone", "rotate_schedules"]);
  const next = structuredClone(config);
  if (Object.hasOwn(input, "timezone")) requireValid(input.timezone === madrid);
  if (Object.hasOwn(input, "auto_rotate")) {
    requireValid(typeof input.auto_rotate === "boolean");
    next.auto_rotate = input.auto_rotate;
  }
  if (Object.hasOwn(input, "rotate_schedules")) {
    const list = input.rotate_schedules;
    requireValid(Array.isArray(list) && list.length === 1);
    const s = list[0];
    onlyFields(s, ["id", "cron", "source", "order"]);
    requireValid(
      s.id === undefined ||
        (typeof s.id === "string" && /^(?:[0-9a-f]{8})?$/.test(s.id)),
    );
    requireValid(
      s.source === "storage" && ["random", "sequential"].includes(s.order),
    );
    requireValid(Array.isArray(s.cron) && s.cron.length === 1);
    parseRule(s.cron[0]);
    next.rotate_schedules = [
      {
        id: s.id || "00000000",
        cron: [...s.cron],
        source: "storage",
        order: s.order,
      },
    ];
    next.rotate_cron = [...s.cron];
    next.rotation_mode = "storage";
    next.sd_rotation_mode = s.order;
  }
  return next;
}

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Madrid",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function localParts(seconds) {
  return Object.fromEntries(
    clock.formatToParts(seconds * 1000).map(({ type, value }) => [type, value]),
  );
}

export function nowInfo(config, nowSeconds) {
  const timestamp = Math.floor(nowSeconds);
  const p = localParts(timestamp);
  return {
    time: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`,
    timestamp,
    timezone: config.timezone,
  };
}

// Strictly after now. The Worker can resume from a missed check with one
// rotation instead of pushing a burst of refreshes to the e-paper display.
export function nextDue(config, nowSeconds) {
  if (!config.auto_rotate) return null;
  const { period, anchor, hour, minute } = parseRule(
    config.rotate_schedules[0].cron[0],
  );
  if (period) {
    return (
      anchor +
      Math.max(1, Math.floor((nowSeconds - anchor) / period) + 1) * period
    );
  }
  const p = localParts(nowSeconds);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, hour, minute) / 1000;
  // Try both Madrid offsets earliest first. Round-trip each through the
  // timezone to skip the spring gap and handle the repeated hour in autumn.
  for (let day = 0; day <= 2; day++) {
    for (const offset of [7200, 3600]) {
      const candidate = wall + day * 86400 - offset;
      if (candidate <= nowSeconds) continue;
      const local = localParts(candidate);
      if (+local.hour === hour && +local.minute === minute) return candidate;
    }
  }
  throw new Error("No se pudo calcular la siguiente rotación.");
}

// EE04's balanced preset and Spectra 6 palette. Offline tests cross-check
// both against the firmware fixtures without shipping test code to the Worker.
export function processing() {
  return {
    exposure: 1,
    saturation: 1,
    toneMode: "contrast",
    contrast: 1,
    strength: 0.9,
    shadowBoost: 0,
    highlightCompress: 1.5,
    midpoint: 0.5,
    colorMethod: "rgb",
    ditherAlgorithm: "floyd-steinberg",
    compressDynamicRange: true,
    scaleMode: "cover",
    backgroundColor: "white",
  };
}

export function palette() {
  return {
    black: { r: 2, g: 2, b: 2 },
    white: { r: 190, g: 200, b: 200 },
    yellow: { r: 205, g: 202, b: 0 },
    red: { r: 135, g: 19, b: 0 },
    blue: { r: 5, g: 64, b: 158 },
    green: { r: 39, g: 102, b: 60 },
    black_y: Math.fround(0.009),
    white_y: Math.fround(0.65),
    gamma: Math.fround(1.42),
  };
}
