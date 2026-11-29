import {
	Box3,
	DirectionalLight,
	PerspectiveCamera,
	PMREMGenerator,
	Scene,
	Vector3,
	WebGLRenderer,
	type Material,
	type Mesh,
	type Object3D,
	type Texture,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export type ModelView = "top" | "bottom" | "iso";

export interface ModelScene {
	lookFrom(view: ModelView): void;
	dispose(): void;
}

const FIELD_OF_VIEW_DEG = 35;
const FIT_MARGIN = 1.15;

interface Orientation {
	/** Unit vector out of the board's top face. */
	normal: Vector3;
	/** Unit vector that is "up" on screen when looking straight at the board. */
	screenUp: Vector3;
	right: Vector3;
}

/**
 * A board is thin: its normal is the shortest axis of its bounding box. glTF is Y-up, so a KiCad board lies in
 * the XZ plane, but deriving the axis keeps other models (a lone component) the right way round too.
 */
function orientationOf(size: Vector3): Orientation {
	if (size.z < size.y && size.z <= size.x) return { normal: new Vector3(0, 0, 1), screenUp: new Vector3(0, 1, 0), right: new Vector3(1, 0, 0) };
	return { normal: new Vector3(0, 1, 0), screenUp: new Vector3(0, 0, -1), right: new Vector3(1, 0, 0) };
}

function disposeMaterial(material: Material): void {
	for (const value of Object.values(material)) {
		if (value && typeof value === "object" && (value as Texture).isTexture) (value as Texture).dispose();
	}
	material.dispose();
}

function disposeTree(root: Object3D): void {
	root.traverse((node) => {
		const mesh = node as Mesh;
		if (!mesh.isMesh) return;
		mesh.geometry.dispose();
		for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) disposeMaterial(material);
	});
}

/** Builds the 3D view inside `container`. Rendering happens only when something changes, to spare a Raspberry Pi. */
export async function createModelScene(container: HTMLElement, glb: ArrayBuffer): Promise<ModelScene> {
	const renderer = new WebGLRenderer({ antialias: true, alpha: true });
	renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
	const canvas = renderer.domElement;
	canvas.className = "ev-model__canvas";
	canvas.tabIndex = 0;
	canvas.setAttribute("aria-label", "3D model. Drag to orbit, scroll or pinch to zoom, right-drag, two-finger drag or arrow keys to pan.");

	const scene = new Scene();
	const pmrem = new PMREMGenerator(renderer);
	const room = new RoomEnvironment();
	const environment = pmrem.fromScene(room, 0.04);
	scene.environment = environment.texture;

	const camera = new PerspectiveCamera(FIELD_OF_VIEW_DEG, 1, 0.001, 1000);
	const keyLight = new DirectionalLight(0xffffff, 1.2);
	keyLight.position.set(0.4, 0.6, 1);
	camera.add(keyLight);
	scene.add(camera);

	let model: Object3D;
	try {
		model = (await new GLTFLoader().parseAsync(glb, "")).scene;
	} catch (error) {
		environment.dispose();
		pmrem.dispose();
		room.dispose();
		renderer.dispose();
		throw new Error(`the file is not a readable GLB model (${error instanceof Error ? error.message : String(error)})`);
	}
	scene.add(model);

	const bounds = new Box3().setFromObject(model);
	const centre = bounds.getCenter(new Vector3());
	const size = bounds.getSize(new Vector3());
	const radius = Math.max(size.length() / 2, 1e-6);
	const orientation = orientationOf(size);
	camera.near = radius / 100;
	camera.far = radius * 100;

	const controls = new OrbitControls(camera, canvas);
	controls.target.copy(centre);
	controls.listenToKeyEvents(canvas);

	let frame = 0;
	const render = (): void => {
		frame = 0;
		renderer.render(scene, camera);
	};
	const requestRender = (): void => {
		if (frame === 0) frame = requestAnimationFrame(render);
	};
	controls.addEventListener("change", requestRender);

	const resize = (): void => {
		const { width, height } = container.getBoundingClientRect();
		if (width === 0 || height === 0) return;
		renderer.setSize(width, height, false);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		requestRender();
	};

	const lookFrom = (view: ModelView): void => {
		const halfAngle = (FIELD_OF_VIEW_DEG * Math.PI) / 360;
		const narrowest = Math.min(1, camera.aspect);
		const distance = (radius * FIT_MARGIN) / Math.sin(Math.atan(Math.tan(halfAngle) * narrowest));
		const direction =
			view === "top"
				? orientation.normal.clone()
				: view === "bottom"
					? orientation.normal.clone().negate()
					: orientation.normal.clone().multiplyScalar(0.75).addScaledVector(orientation.right, 0.45).addScaledVector(orientation.screenUp, -0.65).normalize();
		camera.up.copy(view === "iso" ? orientation.normal : orientation.screenUp);
		camera.position.copy(centre).addScaledVector(direction, distance);
		controls.target.copy(centre);
		controls.update();
		requestRender();
	};

	container.appendChild(canvas);
	const observer = new ResizeObserver(resize);
	observer.observe(container);
	resize();
	lookFrom("iso");

	return {
		lookFrom,
		dispose(): void {
			if (frame !== 0) cancelAnimationFrame(frame);
			observer.disconnect();
			controls.removeEventListener("change", requestRender);
			controls.dispose();
			disposeTree(scene);
			environment.dispose();
			pmrem.dispose();
			room.dispose();
			renderer.dispose();
			renderer.forceContextLoss();
			canvas.remove();
		},
	};
}
