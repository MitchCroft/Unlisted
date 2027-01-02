import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { installUpstream, type Installation } from '../person.test-helper.js';
import { firstLetterOf } from '../jurisdictions/jurisdictions.js';
import { parseUpstreamRecord } from './record.js';

// What `text-details.ts` says of each kind of text is a copy. This holds it against the pinned release.
const upstreamDirectory = liveUpstreamDirectory('the test of which details a text has', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

/** Each text with the details of one person, and again with one of the details changed. */
const TEXTS = `
import json
from fuck_data_brokers import laws, person, regions, templates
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

first = laws.applicable(laws.PLACES['australia'][1])
all_of_them = {name: texts({**BASE, **change}, first) for name, change in CHANGES.items()}
all_of_them['law'] = texts(BASE, laws.applicable(laws.PLACES['new_zealand'][1]))
print(json.dumps({
    'texts': all_of_them,
    'firstLetters': first_letters(),
    'afterAnotherName': after_another_name(),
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
  },
);
