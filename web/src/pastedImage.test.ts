import { describe, expect, it } from "vitest";
import { imageProblem, MAX_IMAGE_BYTES, MAX_IMAGES, pastedFiles, pickPastedImage } from "./pastedImage";

describe("pastedFiles", () => {
  it("attaches files alone or with only their names, never with other text", () => {
    const files: File[] = [new File(["x"], "a.png"), new File(["x"], "b.png")];
    expect(pastedFiles(files, "")).toEqual(files);
    expect(pastedFiles(files, "a.png\nb.png")).toEqual(files);
    expect(pastedFiles(files, "A1\tB1")).toEqual([]);
  });
});

describe("imageProblem", () => {
  it("accepts a supported image within the limits, and names what is wrong otherwise", () => {
    expect(imageProblem(fileOfType("image/webp"), 0)).toBeUndefined();
    expect(imageProblem(fileOfType("image/tiff"), 0)).toMatch(/png, jpeg, gif/);
    const huge: File = fileOfType("image/png");
    Object.defineProperty(huge, "size", { value: MAX_IMAGE_BYTES + 1 });
    expect(imageProblem(huge, 0)).toMatch(/20 MB/);
    expect(imageProblem(new File([], "empty.png", { type: "image/png" }), 0)).toMatch(/empty/);
    expect(imageProblem(fileOfType("image/png"), MAX_IMAGES)).toMatch(/5 images/);
  });
});

function fileOfType(type: string): File {
  return new File(["bytes"], "clipboard", { type });
}

describe("pickPastedImage", () => {
  it("returns the image when the clipboard holds only an image", () => {
    const screenshot: File = fileOfType("image/png");

    expect(pickPastedImage([screenshot], "")).toBe(screenshot);
  });

  it("returns null when the image comes with text (cells copied from Numbers or Excel)", () => {
    expect(pickPastedImage([fileOfType("image/png")], "a\tb\n1\t2")).toBeNull();
  });

  it("treats whitespace-only text as no text", () => {
    const screenshot: File = fileOfType("image/png");

    expect(pickPastedImage([screenshot], "  \n")).toBe(screenshot);
  });

  it("returns null for text only", () => {
    expect(pickPastedImage([], "hola")).toBeNull();
  });

  it("returns null for an image type Claude Code would not read", () => {
    expect(pickPastedImage([fileOfType("image/tiff")], "")).toBeNull();
  });

  it("skips non-image files and picks the first supported image", () => {
    const photo: File = fileOfType("image/jpeg");

    expect(pickPastedImage([fileOfType("application/pdf"), photo], "")).toBe(photo);
  });
});
