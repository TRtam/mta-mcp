/** Ease-in-out cubic curve for cursor movement. */
export function easeInOutCubic(progress: number): number {
  const clamped = Math.max(0, Math.min(1, progress));

  if (clamped < 0.5) {
    return 4 * clamped * clamped * clamped;
  }

  return 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}
