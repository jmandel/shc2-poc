#!/usr/bin/env bun
/** `bun build.ts` writes the calendar import page to dist/ (index.html, app.js, style.css). See site/shared/build-page.ts. */
import { buildPage } from "../site/shared/build-page.ts";
await buildPage(import.meta.dir, "import");
