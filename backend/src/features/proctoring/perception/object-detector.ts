import type * as tf from "@tensorflow/tfjs-core";
import * as cocoSsd from "@tensorflow-models/coco-ssd";
import { base64ToTensor } from "../services/proctoring-service";

export interface DetectedSpatialObject {
	label: "Mobile Phone" | "Book" | "Secondary Screen" | "Audio Earphones" | "Other";
	rawClass: string;
	confidence: number;
	bbox: {
		x: number;
		y: number;
		width: number;
		height: number;
	};
	relativePosition:
		| "top-left"
		| "top-right"
		| "lower-left"
		| "lower-right"
		| "center"
		| "left"
		| "right";
}

let cocoModel: cocoSsd.ObjectDetection | null = null;
let isLoading = false;

export async function initCocoSsd(): Promise<void> {
	if (cocoModel) return;
	if (isLoading) {
		while (isLoading) {
			await new Promise((r) => setTimeout(r, 100));
		}
		return;
	}
	isLoading = true;
	try {
		console.log("[COCO-SSD] Initializing spatial object detector...");
		cocoModel = await cocoSsd.load({ base: "mobilenet_v2" });
		console.log("[COCO-SSD] Spatial object detector initialized successfully.");
	} catch (err) {
		console.error("[COCO-SSD] Failed to load object detection model:", err);
		throw err;
	} finally {
		isLoading = false;
	}
}

function calculateRelativePosition(
	x: number,
	y: number,
	width: number,
	height: number,
	frameWidth = 640,
	frameHeight = 480,
): DetectedSpatialObject["relativePosition"] {
	const centerX = x + width / 2;
	const centerY = y + height / 2;

	const isLeft = centerX < frameWidth * 0.4;
	const isRight = centerX > frameWidth * 0.6;
	const isTop = centerY < frameHeight * 0.4;
	const isBottom = centerY > frameHeight * 0.6;

	if (isTop && isLeft) return "top-left";
	if (isTop && isRight) return "top-right";
	if (isBottom && isLeft) return "lower-left";
	if (isBottom && isRight) return "lower-right";
	if (isLeft) return "left";
	if (isRight) return "right";
	return "center";
}

export interface ObjectDetectionResult {
	objects: DetectedSpatialObject[];
	/** false when the detector could not run — an empty list then means "unknown", not "clean". */
	ok: boolean;
	error?: string;
}

/**
 * Detection with explicit health reporting, used by the live pipeline.
 */
export async function detectSpatialObjectsWithStatus(
	base64Image: string,
	frameWidth = 640,
	frameHeight = 480,
): Promise<ObjectDetectionResult> {
	try {
		await initCocoSsd();
	} catch (err: unknown) {
		return {
			objects: [],
			ok: false,
			error: err instanceof Error ? err.message : "model load failed",
		};
	}
	if (!cocoModel) return { objects: [], ok: false, error: "model unavailable" };
	try {
		const objects = await runDetection(base64Image, frameWidth, frameHeight);
		return { objects, ok: true };
	} catch (err: unknown) {
		return {
			objects: [],
			ok: false,
			error: err instanceof Error ? err.message : "detection failed",
		};
	}
}

/**
 * Detects prohibited objects in the scene with spatial positioning.
 * Legacy helper: swallows errors. Prefer detectSpatialObjectsWithStatus.
 */
export async function detectSpatialObjects(
	base64Image: string,
	frameWidth = 640,
	frameHeight = 480,
): Promise<DetectedSpatialObject[]> {
	const result = await detectSpatialObjectsWithStatus(base64Image, frameWidth, frameHeight);
	if (!result.ok) console.warn("[detectSpatialObjects] Object detection error:", result.error);
	return result.objects;
}

/**
 * COCO-SSD's own cut-off. `detect()` defaults to 0.5, which silently dropped
 * every phone scored 0.38–0.5 before our per-class thresholds ever saw it —
 * and a phone held in a hand on a 480×360 webcam frame usually scores there.
 * We ask for everything ≥ 0.25 and apply per-class thresholds below.
 */
const DETECTOR_MIN_SCORE = 0.25;
const MAX_BOXES = 30;

/**
 * Per-label minimum score. Phones are small and partly covered by fingers, so
 * they get the lowest bar; the temporal state machine (confirmation window)
 * filters one-frame false positives. Screens/TVs are large and often appear
 * in the background, so they need more confidence.
 */
const MIN_SCORE: Record<DetectedSpatialObject["label"], number> = {
	"Mobile Phone": 0.3,
	Book: 0.4,
	"Secondary Screen": 0.5,
	"Audio Earphones": 0.4,
	Other: 1,
};

async function runDetection(
	base64Image: string,
	frameWidth: number,
	frameHeight: number,
): Promise<DetectedSpatialObject[]> {
	if (!cocoModel) throw new Error("model unavailable");

	let tensor: tf.Tensor3D | null = null;
	try {
		tensor = base64ToTensor(base64Image);
		// Use the real frame size for positions (clients send 480×360, not 640×480).
		const [h, w] = tensor.shape;
		const fw = w || frameWidth;
		const fh = h || frameHeight;
		const predictions = await cocoModel.detect(tensor as any, MAX_BOXES, DETECTOR_MIN_SCORE);

		const relevantObjects: DetectedSpatialObject[] = [];

		for (const p of predictions) {
			const cls = p.class.toLowerCase();
			let label: DetectedSpatialObject["label"] | null = null;
			let minScore = 0;

			if (cls === "cell phone" || cls === "phone") {
				label = "Mobile Phone";
				minScore = MIN_SCORE["Mobile Phone"];
			} else if (cls === "remote") {
				// A phone held edge-on is frequently classified as "remote".
				label = "Mobile Phone";
				minScore = 0.4;
			} else if (cls === "book" || cls === "paper") {
				label = "Book";
				minScore = MIN_SCORE.Book;
			} else if (cls === "laptop" || cls === "tv" || cls === "monitor") {
				label = "Secondary Screen";
				minScore = MIN_SCORE["Secondary Screen"];
			} else if (cls === "headphones" || cls === "earbuds" || cls === "headset") {
				label = "Audio Earphones";
				minScore = MIN_SCORE["Audio Earphones"];
			}

			if (label && p.score >= minScore) {
				const [x, y, width, height] = p.bbox;
				relevantObjects.push({
					label,
					rawClass: p.class,
					confidence: Number(p.score.toFixed(2)),
					bbox: {
						x: Math.round(x),
						y: Math.round(y),
						width: Math.round(width),
						height: Math.round(height),
					},
					relativePosition: calculateRelativePosition(x, y, width, height, fw, fh),
				});
			}
		}

		// Highest-confidence detection per label first (the graph uses the first match).
		return relevantObjects.sort((a, b) => b.confidence - a.confidence);
	} finally {
		if (tensor) {
			tensor.dispose();
		}
	}
}
