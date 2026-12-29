const DOMAIN = /[\p{L}\d-]+(?:\.[\p{L}\d-]+)*\.\p{L}{2,}/gu;
const OUR_DOMAIN = /^(?:.+\.)?example\.org$/i;
const DATE = /\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{2}-\d{2})\b/g;
/** Eight digits or more, with at most two spaces, brackets, dots or dashes between any two. */
const PHONE_NUMBER = /\+?\d(?:[ ().-]{0,2}\d){7,}/g;

/** Everything in a text that could be a real address, link or phone number. It cannot see names. */
export function findPossibleLeaks(text: string): string[] {
  return [
    ...(text.match(DOMAIN) ?? []).filter((domain) => !OUR_DOMAIN.test(domain)),
    ...(text.replaceAll(DATE, 'a date').match(PHONE_NUMBER) ?? []),
  ];
}
