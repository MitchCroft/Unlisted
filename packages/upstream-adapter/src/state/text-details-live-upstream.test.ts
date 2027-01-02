import { networkInterfaces } from 'node:os';
import {
  asPersonId,
  hasOldNameInSubject,
  oldDetailsOf,
  RequestReadModel,
  textOfLetter,
} from '@unlisted/core';
import {
  FakeClock,
  FakeRequestRepository,
  noJobsKnown,
  nothingInDoubt,
  RecordingLogger,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { installUpstream, Person, type Installation } from '../person.test-helper.js';
import { firstLetterOf } from '../jurisdictions/jurisdictions.js';
import { parseUpstreamRecord, readUpstreamRecord } from './record.js';

// What `text-details.ts` says of each kind of text is a copy. This holds it against the pinned release.
const upstreamDirectory = liveUpstreamDirectory('the test of which details a text has', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

/** Each text with the details of one person, and again with one of the details changed. */
const TEXTS = `
import json
from fuck_data_brokers import laws, person, regions, templates, tracker
BROKER = {'name': 'Alpha Synthetic', 'email': 'privacy@alpha.example.org'}
BASE = {'name': 'Zoe Example', 'email': 'zoe@example.org', 'email2': 'z@example.net', 'city': 'Perth', 'region': 'Western Australia', 'country': 'Australia', 'place': 'australia'}
CHANGES = {
    'nothing': {}, 'name': {'name': 'Zoe Newname'}, 'addresses': {'email': 'new@example.org'},
    'others': {'email2': 'other@example.net'}, 'reply_only': {'reply_only': True},
    'where': {'city': 'Hobart'}, 'place': {'place': 'new_zealand'},
}

def texts(profile, law):
    request = {'ref': 'req-1', 'subject': 'Subject', 'sent_at': 1764580000, 'state': 'sent', 'answers': []}
    own = laws.applicable(laws.PLACES[profile['place']][1])
    emails = person.lookup_emails(profile)
    found = {
        'letter': templates.first_letter(profile, BROKER, own, 'req-1'),
        'form': templates.form_text(profile, law, 'req-1', 'alpha'),
        'form of the own phone company': templates.form_text(profile, law, 'req-1', 'tel-alpha'),
        'reminder': templates.reminder_letter(profile, BROKER, law, request),
        'final-notice': templates.final_notice(profile, BROKER, law, request),
        'answer-partial': templates.partial_letter(profile, BROKER, request, 'done', emails),
        'answer-partial of a search': templates.search_again_letter(profile, BROKER, request, emails),
    }
    for kind in templates.ANSWERS:
        found['answer-' + kind] = templates.answer_letter(profile, BROKER, law, request, kind)
    return {name: json.dumps(text) for name, text in found.items()}

def first_letters():
    found = {}
    for place, (_, law) in laws.PLACES.items():
        if place not in regions.PLACES:
            found[place] = json.dumps(templates.first_letter({**BASE, 'place': place}, BROKER, laws.applicable(law), 'req-1'))
    return found

def after_another_name():
    request = {'ref': 'req-1', 'subject': templates.first_letter(BASE, BROKER, first, 'req-1')[0], 'sent_at': 1764580000, 'state': 'sent', 'answers': []}
    return templates.reminder_letter({**BASE, **CHANGES['name']}, BROKER, first, request)

def subjects():
    """Of each first letter and form, and whether it has the name."""
    found = []
    for place, (_, law) in laws.PLACES.items():
        law = laws.applicable(law)
        for more in ({}, {'request_subject': 'Remove me'}, {'language': 'de'}):
            profile, broker = {**BASE, 'place': place, 'language': 'de'}, {**BROKER, **more}
            found.append(templates.first_letter(profile, broker, law, 'req-1')[0])
        found.append(tracker.write_letter({**BASE, 'place': place}, BROKER, 'alpha', law, 'req-1', True)[0])
    return [[subject, BASE['name'] in subject] for subject in found]

first = laws.applicable(laws.PLACES['australia'][1])
all_of_them = {name: texts({**BASE, **change}, first) for name, change in CHANGES.items()}
all_of_them['law'] = texts(BASE, laws.applicable(laws.PLACES['new_zealand'][1]))
print(json.dumps({
    'texts': all_of_them,
    'firstLetters': first_letters(),
    'afterAnotherName': after_another_name(),
    'subjects': subjects(),
    'namesNobody': [templates.form_text(BASE, first, 'req-1', key) for key in ('more-serasa', 'more-marknadsinformation-analys-mia-ab')],
}))
`;

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] [review-approve] which details a text has (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    let upstream: Installation;
    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('is the same as for upstream', async () => {
      const { texts, namesNobody } = (await upstream.ask(TEXTS)) as {
        readonly texts: Readonly<Record<string, Readonly<Record<string, string>>>>;
        readonly namesNobody: readonly string[];
      };
      const { nothing = {}, ...changes } = texts;
      const names = Object.keys(nothing);
      expect(names).toHaveLength(13);
      const followUps = new Set(
        names
          .map((name) => name.replace(/ .*/, ''))
          .filter((name) => !/^(letter|form)$/.test(name)),
      );
      const theirs = (name: string) =>
        Object.entries(changes)
          .filter(([, changed]) => changed[name] !== nothing[name])
          .map(([part]) => (part === 'others' || part === 'reply_only' ? 'addresses' : part));
      const ours = ['alpha', 'tel-alpha'].map((key) => {
        const [request] = parseUpstreamRecord(
          JSON.stringify({
            profile: { name: 'Zoe Example' },
            brokers: { [key]: { name: 'Alpha Synthetic', email: 'privacy@alpha.example.org' } },
            requests: {
              'req-1': {
                ...{ ref: 'req-1', broker: key, state: 'form', via: 'form', sent_at: 1 },
                ...{ subject: 'Subject', body: 'Form', email_body: 'Letter' },
              },
            },
            mail: [...followUps].map((label) => ({ ref: 'req-1', label, subject: 'S', body: 'T' })),
          }),
        ).requests;
        return new Map(
          request?.details?.texts.map(({ what, followUp, has }) => [followUp ?? what, has]),
        );
      });
      for (const name of names) {
        const found = ours[name.includes('phone') ? 1 : 0]?.get(name.replace(/ .*/, ''));
        // A form quotes the law of its request, which a later form for it would quote as well.
        const expected = theirs(name).filter(
          (part) => !(name.startsWith('form') && part === 'law'),
        );
        expect([name, new Set(found)]).toEqual([name, new Set(expected)]);
      }
      expect(namesNobody.join('\n')).not.toContain('Zoe');
    });

    it('is the same first letter for two places exactly when upstream writes the same words there', async () => {
      const { firstLetters } = (await upstream.ask(TEXTS)) as {
        readonly firstLetters: Readonly<Record<string, string>>;
      };
      const places = Object.keys(firstLetters).filter(
        (place) => firstLetterOf(place) !== undefined,
      );
      expect(places.length).toBeGreaterThan(70);
      const sameAs = (letterOf: (place: string) => string | undefined) =>
        places.map((place) => [
          place,
          places.filter((other) => letterOf(other) === letterOf(place)),
        ]);
      expect(sameAs(firstLetterOf)).toEqual(sameAs((place) => firstLetters[place]));
    });

    it('is the old name in the subject of a follow-up that is written after a change of the name', async () => {
      const { afterAnotherName } = (await upstream.ask(TEXTS)) as {
        readonly afterAnotherName: readonly [subject: string, text: string];
      };
      const [subject, text] = afterAnotherName;
      expect(subject).toMatch(/^Re: .*Zoe Example/);
      expect(subject).not.toContain('Zoe Newname');
      expect(text).toContain('Zoe Newname');
      expect(text).not.toContain('Zoe Example');
    });

    it('is known for each subject whether it has the name', async () => {
      const { subjects } = (await upstream.ask(TEXTS)) as {
        readonly subjects: readonly (readonly [subject: string, hasName: boolean])[];
      };
      const ours = subjects.map(([subject]) => {
        const request = {
          ...{ ref: 'req-1', broker: 'alpha', state: 'sent', sent_at: 1 },
          ...{ subject, body: 'Letter' },
        };
        const [read] = parseUpstreamRecord(
          JSON.stringify({ profile: { name: 'N' }, brokers: {}, requests: { 'req-1': request } }),
        ).requests;
        return [subject, read?.details?.subject?.has.includes('name')];
      });
      expect(ours).toEqual(subjects);
      const withName = subjects.filter(([, hasName]) => hasName);
      expect(withName.length).toBeGreaterThan(70);
      expect(withName.length).toBeLessThan(subjects.length - 70);
    });

    it('is known of each follow-up whether its subject has the old name, also after the text for a form', async (test) => {
      const names = ['Alpha', 'Bravo', 'Charlie'];
      const zoe = await Person.create(upstream, test.onTestFinished, {
        brokers: names.map((name) => ({
          ...{ name: `${name} Synthetic`, website: `https://${name.toLowerCase()}.example.org` },
          email: `privacy@${name.toLowerCase()}.example.org`,
        })),
      });
      const person = asPersonId('11111111-1111-4111-8111-111111111111');
      const repository = new FakeRequestRepository();
      const read = async () => {
        const record = await readUpstreamRecord(zoe.home);
        if (record === undefined) throw new Error('No record');
        return record;
      };
      const model = new RequestReadModel({
        gateway: { readRecord: read },
        ...{ repository, jobs: noJobsKnown, sendings: nothingInDoubt },
        ...{ clock: new FakeClock(new Date()), logger: new RecordingLogger() },
      });
      const rename = (name: string) =>
        zoe.call('fdb_setup', { name, email: 'zoe@example.org', place: 'australia' });
      /** Of each follow-up that waits: to whom it goes, and whether its subject is said to be old. */
      const marks = async () => {
        expect(await model.rebuild(person)).toMatchObject({ ok: true });
        const { requests } = await repository.list(person);
        const { waiting } = await read();
        const name = String(zoe.rawState().profile['name']);
        return waiting.map((letter) => {
          const request = requests.find(({ ref }) => ref === letter.ref);
          const isOld = hasOldNameInSubject(request, textOfLetter(letter), false);
          // What the app says without a look at the name is what somebody sees who looks.
          expect([letter.subject, isOld]).toEqual([
            letter.subject,
            letter.subject.includes(' from Zoë') && !letter.subject.includes(name),
          ]);
          if (letter.text.includes(name)) {
            expect(oldDetailsOf(request, textOfLetter(letter), false)?.isCertain).not.toBe(true);
          }
          return [letter.brokerName.replace(' Synthetic', ''), isOld];
        });
      };
      const letters = await zoe.writeLetters();
      const [alpha, bravo, charlie] = names.map((name) =>
        letters.find(({ to }) => to === `privacy@${name.toLowerCase()}.example.org`),
      );
      if (!alpha || !bravo || !charlie) throw new Error('A letter is missing');
      await marks();
      await zoe.call('fdb_mark_sent', { refs: [alpha, charlie].map(({ ref }) => ref).join(',') });
      await marks();

      await rename('Zoë Newname');
      await marks();
      // The one that had not gone was written again.
      await zoe.call('fdb_mark_sent', { refs: bravo.ref });
      for (const letter of [alpha, bravo]) await zoe.receiveIdDemand(letter);
      const text = 'Please use our online form at https://charlie.example.org/optout to opt out.';
      await zoe.call('fdb_read_reply', { ref: charlie.ref, text });
      expect(zoe.rawState().requests[charlie.ref]).toMatchObject({ via: 'form' });
      expect((await zoe.command('formproblem', charlie.ref, 'broken')).code).toBe(0);
      const expected = [
        ['Alpha', true],
        ['Bravo', false],
        ['Charlie', true],
      ];
      expect((await marks()).toSorted()).toEqual(expected);

      await rename('Zoë Example');
      expect((await marks()).toSorted()).toEqual([
        ['Alpha', false],
        ['Bravo', true],
        ['Charlie', false],
      ]);
      await rename('Zoë Third');
      expect((await marks()).every(([, isOld]) => isOld)).toBe(true);
    });
  },
);
