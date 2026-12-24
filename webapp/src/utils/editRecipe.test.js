// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultParams, getPreset, processImage } from "@aitjcize/epaper-image-convert";
import { mountApp } from "../test/mount";
import { installFakeCanvas } from "../test/canvas";
import ImageProcessing from "../../src-es/components/ImageProcessing.vue";
import {
  makeQuickRecipe,
  makeRecipe,
  readRecipe,
  restoreManual,
} from "../../src-es/utils/editRecipe";

const frame = { frameWidth: 800, frameHeight: 480 };
const adjusted = {
  sourceWidth: 3200,
  sourceHeight: 2400,
  params: { ...getDefaultParams(), ...getPreset("vivid") },
  scaleMode: "custom",
  uploadParams: {
    ...frame,
    zoom: 0.375,
    panX: -45,
    panY: -120,
    backgroundColorName: "black",
    transform: { rotation: 90, flipH: true },
  },
};

describe("Spanish album edit recipes", () => {
  it("round-trips an edit when the stored JPEG has one quarter of the input width", () => {
    const saved = readRecipe(JSON.parse(JSON.stringify(makeRecipe(adjusted))));
    expect(saved).toMatchObject({
      params: { exposure: 1.1, saturation: 1.6, toneMode: "scurve", compressDynamicRange: false },
      scaleMode: "custom",
      backgroundColor: "black",
      transform: adjusted.uploadParams.transform,
    });
    const layout = restoreManual(saved.manual, { width: 600, height: 800 }, frame);
    expect(layout).toEqual({ zoom: 1.5, panX: -45, panY: -120 });
    expect(
      makeRecipe({
        ...adjusted,
        sourceWidth: 800,
        sourceHeight: 600,
        uploadParams: { ...adjusted.uploadParams, ...layout },
      })
    ).toEqual(saved);
  });

  it.each([
    [2400, 1200, 1, -160, 0],
    [1200, 2400, 0.25, 0, -280],
    [800, 1200, 0, 0, 0],
  ])("replays the quick crop at %i × %i with offset %f", (w, h, offset, x, y) => {
    const recipe = makeQuickRecipe({
      params: getPreset("grayscale"),
      mode: "cover",
      offset,
      sourceWidth: w,
      sourceHeight: h,
    });
    expect(recipe.params.saturation).toBe(0);
    expect(recipe.params.colorMethod).toBe("lab");
    expect(recipe.scaleMode).toBe("custom");
    const result = restoreManual(recipe.manual, { width: w / 2, height: h / 2 }, frame);
    expect(result.panX).toBeCloseTo(x);
    expect(result.panY).toBeCloseTo(y);
    expect(result.zoom).toBeCloseTo(2 * Math.max(800 / w, 480 / h));
  });

  it.each(["fit", "cover"])("opens a centered %s layout regardless of frame defaults", (mode) => {
    expect(
      makeQuickRecipe({ mode, params: { scaleMode: "cover", backgroundColor: "black" } })
    ).toEqual({
      v: 1,
      params: {},
      scaleMode: mode,
      backgroundColor: "white",
      transform: { rotation: 0, flipH: false },
    });
  });

  it("rejects malformed geometry and keeps only validated color controls", () => {
    const valid = makeRecipe(adjusted);
    for (const bad of [
      null,
      8,
      [],
      { ...valid, v: 2 },
      { ...valid, scaleMode: "invalid" },
      { ...valid, transform: { rotation: 45, flipH: true } },
      { ...valid, manual: null },
      { ...valid, manual: { scale: -1, x: 0, y: 0 } },
      { ...valid, manual: { scale: 1, x: NaN, y: 0 } },
    ])
      expect(readRecipe(bad)).toBeNull();
    const params = {
      wifi_password: "not a setting",
      auto_rotate: true,
      exposure: "1",
      saturation: Infinity,
      shadowBoost: 0.6,
      compressDynamicRange: false,
      colorMethod: "invalid",
      ditherAlgorithm: "stucki",
    };
    expect(readRecipe({ ...valid, params }).params).toEqual({
      shadowBoost: 0.6,
      compressDynamicRange: false,
      ditherAlgorithm: "stucki",
    });
  });
});

// Check Vue's actual decode and watcher order. The browser suite tests the
// processor itself; here its arguments and the resulting upload state matter.
vi.mock("@aitjcize/epaper-image-convert", async (importOriginal) => ({
  ...(await importOriginal()),
  processImage: vi.fn((_source, opts) => ({
    canvas: Object.assign(document.createElement("canvas"), {
      width: opts.displayWidth,
      height: opts.displayHeight,
    }),
  })),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("restores manual position on decode, retains it during a color change, then resets on a new file", async () => {
  vi.useFakeTimers();
  installFakeCanvas();
  const context = HTMLCanvasElement.prototype.getContext.getMockImplementation();
  HTMLCanvasElement.prototype.getContext.mockImplementation(function () {
    return { ...context.call(this), putImageData: vi.fn() };
  });
  vi.stubGlobal(
    "Image",
    class {
      set src(_url) {
        this.width = 800;
        this.height = 600;
        queueMicrotask(() => this.onload());
      }
    }
  );
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:photo");
  const editRecipe = makeRecipe(adjusted);
  const params = { ...editRecipe.params, scaleMode: "cover", backgroundColor: "white" };
  const wrapper = mountApp(ImageProcessing, {
    props: { params, editRecipe, imageFile: new File(["jpeg"], "copy.jpg") },
    global: { stubs: { ToneCurve: true } },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(wrapper.emitted("processed")).toHaveLength(1);
  const upload = { ...adjusted.uploadParams, zoom: 1.5 };
  expect(wrapper.vm.scaleMode).toBe("custom");
  expect(wrapper.vm.getUploadParams()).toMatchObject(upload);
  const [canvas, opts] = processImage.mock.calls[0];
  expect([canvas.width, canvas.height]).toEqual([600, 800]);
  expect(opts).toMatchObject({
    scaleMode: "custom",
    zoom: 1.5,
    panX: -45,
    panY: -120,
    backgroundColor: "black",
  });
  await wrapper.setProps({ params: { ...params, exposure: 1.4 } });
  await vi.advanceTimersByTimeAsync(300);
  expect(processImage.mock.calls.at(-1)[1].params.exposure).toBe(1.4);
  expect(wrapper.vm.scaleMode).toBe("custom");
  expect(wrapper.vm.getUploadParams()).toMatchObject(upload);
  await wrapper.setProps({ editRecipe: null, imageFile: new File(["jpeg"], "new.jpg") });
  await vi.advanceTimersByTimeAsync(0);
  expect(wrapper.vm.scaleMode).toBe("cover");
  expect(wrapper.vm.getUploadParams()).toMatchObject({
    backgroundColorName: "white",
    transform: { rotation: 0, flipH: false },
  });
});
