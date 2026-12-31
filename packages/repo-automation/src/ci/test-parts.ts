/** Not written yet: all tests run on one machine. */
export const TEST_PARTS: readonly (readonly string[])[] = [[]];

export function partOf(_file: string, _parts = TEST_PARTS): number {
  return 1;
}

export function inOrderOfPart<File>(
  files: readonly File[],
  _nameOf: (file: File) => string,
  _parts = TEST_PARTS,
): readonly File[] {
  return files;
}
