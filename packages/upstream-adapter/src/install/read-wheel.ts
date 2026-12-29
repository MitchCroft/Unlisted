/** The files in a wheel, by path. */
export type WheelFiles = ReadonlyMap<string, Buffer>;

export function readWheel(_archive: Buffer): WheelFiles {
  return new Map();
}
