// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import AlbumGallery from "../../src-es/components/AlbumGallery.vue";
import { useAppStore } from "../../src-es/stores";
import { panelCanvas } from "../../src-es/utils/panelPreview";
import { flushPromises, mountApp } from "../test/mount";

vi.mock("../../src-es/utils/panelPreview", () => ({ panelCanvas: vi.fn() }));

function gallery(count = 1) {
  const callbacks = new Map();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb) {
        this.cb = cb;
      }
      observe(target) {
        callbacks.set(target, this.cb);
      }
      unobserve(target) {
        callbacks.delete(target);
      }
      disconnect() {}
    }
  );
  const fetch = vi.fn(async () => ({ ok: true, blob: async () => new Blob(["packed"]) }));
  vi.stubGlobal("fetch", fetch);
  const create = vi.fn(() => "blob:panel");
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    }
  );
  panelCanvas.mockResolvedValue({ toBlob: (cb) => cb(new Blob(["ink"])) });
  const wrapper = mountApp(AlbumGallery, { attachTo: document.body });
  const store = useAppStore();
  store.images = Array.from({ length: count }, (_, i) => ({
    album: "Mamá & yo",
    filename: `foto ${i}.EPDGZ`,
    thumbnail: `foto ${i}.jpg`,
  }));
  function visible(i, isIntersecting = true) {
    const target = wrapper.findAll(".gallery-preview")[i].element;
    callbacks.get(target)([{ target, isIntersecting }]);
  }
  return { wrapper, store, visible, fetch, revoke };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Álbumes del marco", () => {
  it("uses the displayed ink rendition for a visible tile and shares it with its dialog", async () => {
    const { wrapper, visible, fetch } = gallery();
    await flushPromises();
    expect(fetch).not.toHaveBeenCalled();
    visible(0);
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith(
      "/api/image?filepath=Mam%C3%A1%20%26%20yo%2Ffoto%200.EPDGZ",
      expect.objectContaining({ cache: "no-store" })
    );
    expect(wrapper.find(".gallery-preview img").attributes("src")).toBe("blob:panel");
    await wrapper.find(".gallery-preview").trigger("click");
    await flushPromises();
    visible(0, false);
    await flushPromises();
    expect(document.querySelector(".v-dialog .confirm-thumb")?.getAttribute("src")).toBe(
      "blob:panel"
    );
    expect(panelCanvas).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("falls back to the thumbnail on bad data or missing files and leaves ordinary images alone", async () => {
    const { wrapper, store, visible, fetch } = gallery(3);
    store.images[2].filename = "foto 2.png";
    panelCanvas.mockRejectedValueOnce(new Error("bad ink"));
    fetch.mockResolvedValueOnce({ ok: false });
    await flushPromises();
    visible(0);
    visible(1);
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(2);
    const images = wrapper.findAll(".gallery-preview img");
    expect(images).toHaveLength(3);
    images.forEach((img, i) =>
      expect(img.attributes("src")).toBe(
        `/api/image?filepath=Mam%C3%A1%20%26%20yo%2Ffoto%20${i}.jpg`
      )
    );
  });

  it("limits simultaneous transfers, skips scrolled-away rows and releases preview URLs", async () => {
    const { visible, fetch, revoke } = gallery(4);
    const pending = Promise.withResolvers();
    fetch.mockImplementation(() => pending.promise);
    await flushPromises();
    for (let i = 0; i < 4; i++) visible(i);
    expect(fetch).toHaveBeenCalledTimes(2);
    visible(1, false);
    visible(2, false);
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
    pending.resolve({ ok: true, blob: async () => new Blob(["packed"]) });
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2][0]).toContain("foto%203.EPDGZ");
    visible(0, false);
    expect(revoke).toHaveBeenCalledWith("blob:panel");
  });
});
