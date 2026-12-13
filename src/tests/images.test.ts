import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { comparePngs, cropPng, getPixel } from "../images.js";

function temporaryDirectory(t: test.TestContext): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mta-mcp-images-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeImage(
  filePath: string,
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number, number],
): void {
  const png = new PNG({ width, height });

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (width * y + x) * 4;
      const [r, g, b, a] = paint(x, y);
      png.data[index] = r;
      png.data[index + 1] = g;
      png.data[index + 2] = b;
      png.data[index + 3] = a;
    }
  }

  writeFileSync(filePath, PNG.sync.write(png));
}

function setPixel(filePath: string, x: number, y: number, rgba: [number, number, number, number]): void {
  const png = PNG.sync.read(readFileSync(filePath));
  const index = (png.width * y + x) * 4;

  png.data[index] = rgba[0];
  png.data[index + 1] = rgba[1];
  png.data[index + 2] = rgba[2];
  png.data[index + 3] = rgba[3];

  writeFileSync(filePath, PNG.sync.write(png));
}

test("reads an RGBA pixel", (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, "pixel.png");
  writeImage(filePath, 4, 4, (x, y) => (x === 0 && y === 0 ? [255, 0, 0, 255] : [0, 0, 0, 255]));

  assert.deepEqual(getPixel(filePath, 0, 0), { r: 255, g: 0, b: 0, a: 255 });
  assert.deepEqual(getPixel(filePath, 3, 3), { r: 0, g: 0, b: 0, a: 255 });
  assert.throws(() => getPixel(filePath, 4, 0), /outside the image/);
});

test("crops a region into a new image", (t) => {
  const directory = temporaryDirectory(t);
  const sourcePath = path.join(directory, "source.png");
  const destinationPath = path.join(directory, "crop", "cropped.png");
  writeImage(sourcePath, 4, 4, (x, y) => (x < 2 && y < 2 ? [10, 20, 30, 255] : [1, 2, 3, 255]));

  const result = cropPng(sourcePath, 0, 0, 2, 2, destinationPath);

  assert.equal(result.width, 2);
  assert.equal(result.height, 2);
  assert.deepEqual(getPixel(destinationPath, 1, 1), { r: 10, g: 20, b: 30, a: 255 });
  assert.throws(() => cropPng(sourcePath, 3, 3, 2, 2, destinationPath), /does not fit/);
});

test("reports identical images as unchanged", (t) => {
  const directory = temporaryDirectory(t);
  const beforePath = path.join(directory, "before.png");
  const afterPath = path.join(directory, "after.png");
  writeImage(beforePath, 4, 4, () => [40, 50, 60, 255]);
  writeImage(afterPath, 4, 4, () => [40, 50, 60, 255]);

  const difference = comparePngs(beforePath, afterPath);

  assert.equal(difference.changedPixels, 0);
  assert.equal(difference.changedFraction, 0);
  assert.equal(difference.boundingBox, null);
});

test("locates changed pixels and respects tolerance", (t) => {
  const directory = temporaryDirectory(t);
  const beforePath = path.join(directory, "before.png");
  const afterPath = path.join(directory, "after.png");
  writeImage(beforePath, 4, 4, () => [0, 0, 0, 255]);
  writeImage(afterPath, 4, 4, () => [0, 0, 0, 255]);
  setPixel(afterPath, 1, 2, [0, 255, 0, 255]);

  const difference = comparePngs(beforePath, afterPath);
  assert.equal(difference.changedPixels, 1);
  assert.deepEqual(difference.boundingBox, { left: 1, top: 2, right: 1, bottom: 2 });
  assert.ok(difference.meanDelta > 0);

  const lowTolerance = comparePngs(beforePath, afterPath, 255);
  assert.equal(lowTolerance.changedPixels, 0);

  setPixel(afterPath, 1, 2, [0, 10, 0, 255]);
  const nearTolerance = comparePngs(beforePath, afterPath, 10);
  assert.equal(nearTolerance.changedPixels, 0);
});

test("rejects images of different sizes", (t) => {
  const directory = temporaryDirectory(t);
  const beforePath = path.join(directory, "before.png");
  const afterPath = path.join(directory, "after.png");
  writeImage(beforePath, 4, 4, () => [0, 0, 0, 255]);
  writeImage(afterPath, 2, 2, () => [0, 0, 0, 255]);

  assert.throws(() => comparePngs(beforePath, afterPath), /differ in size/);
});
