#!/usr/bin/env bun
/** `bun build.ts` writes the squeeze lab to dist/ (index.html, app.js, style.css). See site/shared/build-page.ts. */
import { buildPage } from "../site/shared/build-page.ts";

export async function buildLab(): Promise<void> {
  await buildPage(import.meta.dir, "lab");
}

if (import.meta.main) {
  await buildLab();
}
