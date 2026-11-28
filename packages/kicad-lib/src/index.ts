export type {
	Box,
	Box3,
	FootprintModel,
	FootprintOptions,
	FootprintSpec,
	ItemFacts,
	LintIssue,
	Pad,
	PinElectrical,
	PinShape,
	Solid,
	SymbolGraphic,
	SymbolModel,
	SymbolPin,
	SymbolSpec,
	SymbolSpecPin,
	ThermalPadSpec,
	Vec3,
} from "./types.js";
export { PIN_ELECTRICAL_TYPES, PIN_SHAPES, SYMBOL_GRAPHICS } from "./types.js";

// Symbols. `composeSymbolLibrary` / `symbolNodes` are kicad-core's (one implementation, also used by parts).
export { composeSymbolLibrary, symbolNodes } from "@eisler/kicad-core";
export { pinBodyEnd, pinEndpoint, pinSide, readSymbolFile, readSymbolLibrary, symbolModel, symbolShapes } from "./symbol-read.js";
export type { SymbolShape } from "./symbol-read.js";
export { buildSymbol, naturalCompare, symbolPath, writeSymbol } from "./symbol-build.js";

// Footprints.
export { footprintGraphics, footprintModel, footprintTexts, padBox, readFootprint, readFootprintFile } from "./footprint-read.js";
export type { FootprintGraphic, FootprintText } from "./footprint-read.js";
export { buildFootprint, footprintPath, footprintPlan, modelReference, renderFootprint, writeFootprint } from "./footprint-build.js";
export type { FootprintPlan } from "./footprint-build.js";

// 3D models.
export { circleProfile, CYLINDER_SIDES, rectProfile, stepBoundingBox, writeStep } from "./step.js";
export { buildPackageModel, modelPath, writeModel } from "./model.js";
export { previewBoard } from "./preview.js";
export { itemFrame, renderModelGlb } from "./render.js";

// Facts and lint.
export { contentHash, footprintFacts, modelFacts, pinPadAgreement, symbolFacts } from "./facts.js";
export { footprintClasses, lintFootprint, lintSymbol, symbolClasses, uncomputedProperties } from "./lint.js";
export { houseStyle, pinLengthFor } from "./style.js";
export type { HouseStyle } from "./style.js";
export type { WriteResult } from "./write.js";

// Checks and tools.
export { checks, SNAPSHOT } from "./checks.js";
export { createToolPackage } from "./tools.js";
export type { LibToolDeps } from "./tools.js";
