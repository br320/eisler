/**
 * `@eisler/web` is an application, not a library: `npm run build -w @eisler/web` writes the site to
 * `dist-static/`. This module only exports what another package may need to link into the app.
 */
export { anchorFromSearch, artifactLink, routes } from "./links.js";
