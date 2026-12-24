// Album files are shared on the LAN. Read only the fields needed by the editor,
// never spread arbitrary metadata into the settings store.
const ranges = {
  exposure: [0.5, 2],
  saturation: [0, 2], // The black-and-white preset uses zero.
  contrast: [0.5, 2],
  strength: [0, 1],
  shadowBoost: [-1, 1],
  highlightCompress: [0.5, 5],
  midpoint: [0.3, 0.7],
};
const options = {
  toneMode: ["contrast", "scurve"],
  colorMethod: ["rgb", "lab"],
  ditherAlgorithm: ["floyd-steinberg", "stucki", "burkes", "sierra"],
};
const within = (n, low, high) => Number.isFinite(n) && n >= low && n <= high;

function processingParams(input) {
  const params = {};
  for (const [key, [min, max]] of Object.entries(ranges)) {
    if (within(input?.[key], min, max)) params[key] = input[key];
  }
  for (const [key, values] of Object.entries(options)) {
    if (values.includes(input?.[key])) params[key] = input[key];
  }
  if (typeof input?.compressDynamicRange === "boolean")
    params.compressDynamicRange = input.compressDynamicRange;
  return params;
}

export function readRecipe(recipe) {
  if (recipe?.v !== 1) return null;
  const { scaleMode, backgroundColor, transform, manual } = recipe;
  if (
    !["fit", "cover", "custom"].includes(scaleMode) ||
    !["white", "black"].includes(backgroundColor) ||
    ![0, 90, 180, 270].includes(transform?.rotation) ||
    typeof transform.flipH !== "boolean"
  )
    return null;
  const clean = {
    v: 1,
    params: processingParams(recipe.params),
    scaleMode,
    backgroundColor,
    transform: { rotation: transform.rotation, flipH: transform.flipH },
  };
  if (scaleMode === "custom") {
    if (
      !within(manual?.scale, 0.001, 1024) ||
      !within(manual.x, -2048, 2048) ||
      !within(manual.y, -2048, 2048)
    )
      return null;
    clean.manual = { scale: manual.scale, x: manual.x, y: manual.y };
  }
  return clean;
}

// The photo stored for future editing can be much smaller than the iPhone
// original. Keep its drawn long edge relative to the frame's long edge, so
// rotation and resampling cannot change the crop. Pan is in output pixels.
export function makeRecipe({ params, scaleMode, uploadParams = {}, sourceWidth, sourceHeight }) {
  const {
    backgroundColorName = "white",
    transform = { rotation: 0, flipH: false },
    zoom,
    panX,
    panY,
    frameWidth = 800,
    frameHeight = 480,
  } = uploadParams;
  const recipe = { v: 1, params, scaleMode, backgroundColor: backgroundColorName, transform };
  if (scaleMode === "custom") {
    recipe.manual = {
      scale: (zoom * Math.max(sourceWidth, sourceHeight)) / Math.max(frameWidth, frameHeight),
      x: panX / frameWidth,
      y: panY / frameHeight,
    };
  }
  return readRecipe(recipe);
}

export function restoreManual(manual, source, { frameWidth, frameHeight }) {
  return {
    zoom:
      (manual.scale * Math.max(frameWidth, frameHeight)) / Math.max(source.width, source.height),
    panX: manual.x * frameWidth,
    panY: manual.y * frameHeight,
  };
}

// The quick uploader draws into an 800 × 480 landscape canvas. A non-central
// crop has to reopen in Manual, where its position can be adjusted again.
export function makeQuickRecipe({ params, mode, offset = 0.5, sourceWidth, sourceHeight }) {
  if (mode === "fit" || (mode === "cover" && offset === 0.5))
    return makeRecipe({ params, scaleMode: mode });
  if (mode !== "cover" || !within(offset, 0, 1)) return null;
  const zoom = Math.max(800 / sourceWidth, 480 / sourceHeight);
  return makeRecipe({
    params,
    sourceWidth,
    sourceHeight,
    scaleMode: "custom",
    uploadParams: {
      zoom,
      panX: (800 - sourceWidth * zoom) * offset,
      panY: (480 - sourceHeight * zoom) * offset,
    },
  });
}
