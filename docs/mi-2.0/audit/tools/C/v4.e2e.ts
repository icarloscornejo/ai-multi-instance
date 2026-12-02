// Runs the V4 measurement script (../v4.mjs) inside the Playwright runner.
import { test } from "/Users/icarloscornejo/claude-multi-instance/node_modules/@playwright/test/index.mjs";

test("v4 measurements", async () => {
  test.setTimeout(180_000);
  await import("/Users/icarloscornejo/Desktop/mi-comparacion/detalle/C-scratch/v4.mjs");
});
