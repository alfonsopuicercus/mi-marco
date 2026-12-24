import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useAppStore } from "../../src-es/stores/app.js";
import { useSettingsStore } from "../../src-es/stores/settings.js";
import { fakeFetch, jsonResponse, textResponse } from "../test/fakeFetch.js";

describe("Spanish frame controls", () => {
  beforeEach(() => setActivePinia(createPinia()));
  afterEach(() => vi.unstubAllGlobals());

  it("uses Spanish album labels but keeps paths and API names unchanged", async () => {
    const fetch = fakeFetch({
      "POST /api/move": textResponse("That album has an image of the same name", 409),
    });
    vi.stubGlobal("fetch", fetch);
    const store = useAppStore();
    expect(store.albumLabel(store.selectedAlbum)).toBe("General");
    expect(store.albumLabel("Downloads")).toBe("Descargas");
    expect(store.albumLabel("Vacaciones")).toBe("Vacaciones");
    const result = await store.moveImage(store.selectedAlbum, "foto.png", "Downloads");
    expect(fetch.calls[0].body).toEqual({ filepath: "Default/foto.png", album: "Downloads" });
    expect(result).toEqual({
      success: false,
      message: "Ya hay una foto con ese nombre en el álbum de destino.",
    });
  });

  it("translates frame diagnostics and keeps the original configuration for comparisons", async () => {
    const fetch = fakeFetch({
      "GET /api/config": { last_fetch_error: "Server returned HTTP 404" },
      "POST /api/wifi/mode": jsonResponse({ error: "A WiFi network name is required" }, 400),
      "PATCH /api/config": { status: "error", message: "Schedule 2: invalid cron rule" },
    });
    vi.stubGlobal("fetch", fetch);
    const store = useSettingsStore();
    await store.loadDeviceSettings();
    expect(store.deviceSettings.lastFetchError).toContain("código HTTP 404");
    expect(await store.saveDeviceSettings()).toEqual({
      success: true,
      message: "No hay cambios que guardar.",
    });
    expect(fetch.to("PATCH /api/config")).toHaveLength(0);
    expect(await store.switchWifiMode("sta")).toEqual({
      success: false,
      message: "Introduce el nombre de la red wifi.",
    });
    store.deviceSettings.deviceName = "Marco";
    expect((await store.saveDeviceSettings()).message).toBe(
      "Horario 2. La regla cron no es válida."
    );
    expect(fetch.to("PATCH /api/config")[0].body).toEqual({ device_name: "Marco" });
  });
});
