import { fileURLToPath } from "node:url";
import path from "node:path";

/** Package root; `src/` and `dist/` are both one level below it. */
export const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const CONTENT_ROOT = path.join(PACKAGE_ROOT, "content");
export const SOURCES_ROOT = path.join(PACKAGE_ROOT, "sources");
