import { DamagedStateError } from './errors.js';
import { decode, isRecord, isString, own, parseJsonRecord } from './json.js';
import { readStateFile } from './state-file.js';

/**
 * The address that letters go from, as upstream takes it from the person's record when it sends.
 * Undefined when it writes to each broker from another address: then the person has set up a domain of
 * their own for that, which the app cannot do yet.
 */
export async function readSender(home: string): Promise<string | undefined> {
  const bytes = await readStateFile(home);
  const profile = bytes === undefined ? undefined : own(parseJsonRecord(decode(bytes)), 'profile');
  if (!isRecord(profile)) throw new DamagedStateError('it does not have the details of the person');
  const [email, ownDomain = ''] = [own(profile, 'email'), own(profile, 'alias_domain')];
  if (!isString(email) || !isString(ownDomain)) {
    throw new DamagedStateError('it does not say which address letters go from');
  }
  return ownDomain === '' ? email : undefined;
}
