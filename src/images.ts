import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";

export interface Pixel {
    r: number;
    g: number;
    b: number;
    a: number;
}

export function readPng(filePath: string): PNG {
    return PNG.sync.read(readFileSync(filePath));
}

export function getPixel(filePath: string, x: number, y: number): Pixel {
    const png = readPng(filePath);
    const left = Math.round(x);
    const top = Math.round(y);

    if (left < 0 || top < 0 || left >= png.width || top >= png.height) {
        throw new Error(`Pixel ${left},${top} is outside the image (${png.width}x${png.height}).`);
    }

    const index = (png.width * top + left) * 4;
    return {
        r: png.data[index],
        g: png.data[index + 1],
        b: png.data[index + 2],
        a: png.data[index + 3],
    };
}

export function cropPng(
    sourcePath: string,
    x: number,
    y: number,
    width: number,
    height: number,
    destinationPath: string,
): { path: string; width: number; height: number } {
    const source = readPng(sourcePath);
    const left = Math.round(x);
    const top = Math.round(y);

    if (left < 0 || top < 0 || width <= 0 || height <= 0 || left + width > source.width || top + height > source.height) {
        throw new Error(
            `Crop ${left},${top} ${width}x${height} does not fit inside ${source.width}x${source.height}.`,
        );
    }

    const cropped = new PNG({ width, height });

    for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
            const sourceIndex = (source.width * (top + row) + (left + column)) * 4;
            const destinationIndex = (width * row + column) * 4;

            cropped.data[destinationIndex] = source.data[sourceIndex];
            cropped.data[destinationIndex + 1] = source.data[sourceIndex + 1];
            cropped.data[destinationIndex + 2] = source.data[sourceIndex + 2];
            cropped.data[destinationIndex + 3] = source.data[sourceIndex + 3];
        }
    }

    mkdirSync(path.dirname(destinationPath), { recursive: true });
    writeFileSync(destinationPath, PNG.sync.write(cropped));

    return { path: destinationPath, width, height };
}

export interface ImageDifference {
    width: number;
    height: number;
    totalPixels: number;
    changedPixels: number;
    changedFraction: number;
    tolerance: number;
    meanDelta: number;
    boundingBox: { left: number; top: number; right: number; bottom: number } | null;
}

export function comparePngs(beforePath: string, afterPath: string, tolerance = 0): ImageDifference {
    const before = readPng(beforePath);
    const after = readPng(afterPath);

    if (before.width !== after.width || before.height !== after.height) {
        throw new Error(
            `Images differ in size: ${before.width}x${before.height} and ${after.width}x${after.height}.`,
        );
    }

    let changedPixels = 0;
    let totalDelta = 0;
    let left = before.width;
    let top = before.height;
    let right = -1;
    let bottom = -1;

    for (let row = 0; row < before.height; row++) {
        for (let column = 0; column < before.width; column++) {
            const index = (before.width * row + column) * 4;
            const delta = Math.max(
                Math.abs(before.data[index] - after.data[index]),
                Math.abs(before.data[index + 1] - after.data[index + 1]),
                Math.abs(before.data[index + 2] - after.data[index + 2]),
                Math.abs(before.data[index + 3] - after.data[index + 3]),
            );

            totalDelta += delta;

            if (delta > tolerance) {
                changedPixels++;

                if (column < left) left = column;
                if (row < top) top = row;
                if (column > right) right = column;
                if (row > bottom) bottom = row;
            }
        }
    }

    const totalPixels = before.width * before.height;

    return {
        width: before.width,
        height: before.height,
        totalPixels,
        changedPixels,
        changedFraction: totalPixels === 0 ? 0 : changedPixels / totalPixels,
        tolerance,
        meanDelta: totalPixels === 0 ? 0 : totalDelta / totalPixels,
        boundingBox:
            changedPixels === 0
                ? null
                : {
                      left,
                      top,
                      right,
                      bottom,
                  },
    };
}
