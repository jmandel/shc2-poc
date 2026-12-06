#!/usr/bin/env bun
/** `bun build.ts` writes the calendar import page to dist/ (index.html, app.js, style.css). See site/shared/build-page.ts. */
import { buildPage } from "../site/shared/build-page.ts";

export async function buildImport(): Promise<void> {
  await buildPage(import.meta.dir, "import");
}

if (import.meta.main) {
  await buildImport();
}
