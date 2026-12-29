/** Everything in a text that could be a real address, link or phone number. It cannot see names. */
export function findPossibleLeaks(text: string): string[] {
  const domains = [...text.matchAll(/(?:@|https?:\/\/)([\w.-]*\w)/g)].map(
    (match) => match[1] ?? '',
  );
  return [
    ...domains.filter((domain) => !/^(?:.+\.)?example\.org$/.test(domain)),
    ...(text.match(/\+?\d(?:[ ()-]?\d){8,}/g) ?? []),
  ];
}
