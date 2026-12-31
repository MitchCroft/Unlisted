import { isSameProfile, type PersonAnswer, type PersonProfile } from '@unlisted/core';

/**
 * The only place that reads the version of somebody's details, and a test checks that. The version says
 * what a yes is for, so one that belongs to details that nobody saw would make up an agreement.
 */

/**
 * The version to send back as `basedOn`. `shown` has to be what the page shows, and not an answer that
 * came while something was being saved: `versionIfSeen` is for that. 0 for a page without details.
 */
export const versionOnPage = (shown: { readonly detailsVersion: number } | undefined): number =>
  shown?.detailsVersion ?? 0;

/**
 * The version in a newer answer, if its details are those that were on the page. Undefined means that
 * somebody else has changed them: show that, save nothing more, and never send a yes.
 */
export const versionIfSeen = (newest: PersonAnswer, seen: PersonProfile): number | undefined =>
  newest.details !== undefined && isSameProfile(newest.details, seen)
    ? newest.detailsVersion
    : undefined;
