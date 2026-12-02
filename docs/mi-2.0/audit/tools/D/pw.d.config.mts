import base from "/Users/icarloscornejo/claude-multi-instance/web/playwright.config.ts";
export default {
  ...base,
  testDir: "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/spec",
  outputDir: "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/D-scratch/test-output",
  workers: 4,
  retries: 0,
};
