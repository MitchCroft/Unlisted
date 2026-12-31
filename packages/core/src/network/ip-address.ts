/**
 * The four numbers of an IPv4 address in its plain form. A zero in front is refused, because some programs
 * then read octal.
 */
export function readIpv4(address: string): readonly number[] | undefined {
  const parts = address.split('.');
  const isPlain =
    parts.length === 4 &&
    parts.every((part) => /^(?:0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255);
  return isPlain ? parts.map(Number) : undefined;
}

/**
 * The eight groups of an IPv6 address in small letters. Undefined when it is none, or has an IPv4 address
 * written in it.
 */
export function readIpv6(address: string): readonly number[] | undefined {
  const [start = [], end, ...more] = address
    .split('::')
    .map((half) => (half === '' ? [] : half.split(':')));
  const missing = 8 - start.length - (end?.length ?? 0);
  if (more.length > 0 || (end === undefined ? missing !== 0 : missing < 1)) return undefined;
  const groups = [...start, ...Array<string>(missing).fill('0'), ...(end ?? [])];
  return groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))
    ? groups.map((group) => parseInt(group, 16))
    : undefined;
}
