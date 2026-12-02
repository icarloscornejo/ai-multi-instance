import base from "/Users/icarloscornejo/claude-multi-instance/web/playwright.config.ts";
export default {
  ...base,
  testDir: "/Users/icarloscornejo/Desktop/mi-comparacion/detalle/B-scratch",
  outputDir: "/private/tmp/claude-501/-Users-icarloscornejo-Desktop-Work-Orquestador/c6cb365e-4fd9-4312-b0a1-2898515bd69c/scratchpad/B-test-output",
  workers: 4,
  timeout: 90_000,
};
