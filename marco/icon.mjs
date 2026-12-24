import { chromium } from "../webapp/node_modules/playwright/index.mjs";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
const browser = await chromium.launch({
  channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome",
});
try {
  const page = await browser.newPage({ viewport: { width: 180, height: 180 } });
  await page.setContent(
    '<style>body{margin:0}</style><svg viewBox="0 0 180 180" xmlns="http://www.w3.org/2000/svg"><rect width="180" height="180" fill="#00534b"/><rect x="25" y="34" width="130" height="112" rx="15" fill="#fcf8f1"/><rect x="35" y="44" width="110" height="92" rx="8" fill="#00534b"/><path d="M47 111L71 85Q76 80 81 85L97 101L108 92Q113 87 118 92L133 107V120Q133 124 129 124H51Q47 124 47 120Z" fill="#fcf8f1"/><path d="M112 82C109 79 96 71 96 62C96 52 108 51 112 58C116 51 128 52 128 62C128 71 115 79 112 82Z" fill="#ffb38b"/></svg>',
  );
  await page.screenshot({
    path: fileURLToPath(new URL("./apple-touch-icon.png", import.meta.url)),
  });
} finally {
  await browser.close();
}
