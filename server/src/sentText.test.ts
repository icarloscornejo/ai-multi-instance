import { describe, expect, it } from "vitest";
import { sentText } from "./sentText";

describe("sentText", () => {
  it("removes exactly the images that were sent, wherever the CLI put them", () => {
    const wanted = "what is it?\nsecond line";
    expect(sentText("[Image #2] [Image #3]what is it?\nsecond line\n[Image]\n[Image]", 2)).toBe(wanted);
    expect(sentText("[Image]\n[Image #1] what is it?\nsecond line", 1)).toBe(wanted);
  });

  it("keeps a marker the person typed inside the text", () => {
    expect(sentText("[Image #2] see [Image #1]\n[Image]", 1)).toBe("see [Image #1]");
  });

  it("matches nothing when the record carries more or fewer images than were sent", () => {
    expect(sentText("[Image #1] [Image #2] hi\n[Image]\n[Image]", 1)).toBeUndefined();
    expect(sentText("hi", 1)).toBeUndefined();
  });

  it("leaves a message without images as it is", () => {
    expect(sentText("  [Image #1] quoted by hand \n", 0)).toBe("[Image #1] quoted by hand");
  });
});
