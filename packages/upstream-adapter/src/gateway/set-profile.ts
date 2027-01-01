import { UpstreamError, type PersonProfile } from '@unlisted/core';
import { askFirst } from './decisions-upstream.js';
import type { PersonJob } from './job.js';

/** Upstream also rewrites what has not gone in the same call (`tracker.redraft`). */
export async function setProfile(job: PersonJob, profile: PersonProfile): Promise<void> {
  const { name, email, otherEmails = [], replyOnly = false, place } = profile;
  // Upstream takes one text for all of them, so it would take a comma for the start of another.
  if (otherEmails.some((address) => address.trim() === '' || address.includes(','))) {
    throw new UpstreamError('refused', 'One of the other email addresses is not one address');
  }
  const details = {
    name,
    email,
    email2: otherEmails.join(', '),
    reply_only: replyOnly ? 'yes' : '',
    // Upstream replaces the whole profile, so what is left out is taken away.
    city: profile.city ?? '',
    region: profile.region ?? '',
    country: profile.country ?? '',
    place,
  };
  // After an update this call also takes in the new broker list. `fdb_status` before it would do that
  // too, but it leaves an empty record for a new person whose details are then refused.
  await job.run((upstream) => askFirst(upstream, 'fdb_setup', details), { newPlace: place });
}
