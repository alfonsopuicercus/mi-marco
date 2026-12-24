export function isSpanishPanel(path, params) {
  return path === "/original" && new URLSearchParams(params).get("es") === "1";
}
export const spanishPanel =
  typeof window !== "undefined" && isSpanishPanel(window.location.pathname, window.location.search);
if (spanishPanel) {
  document.documentElement.lang = "es";
  document.title = "Mi marco";
}
