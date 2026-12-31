import { useCallback, useMemo, useState } from 'react';
import {
  ROUTES,
  checkProfile,
  isSameProfile,
  placeListOf,
  withoutFieldName,
  type AddsCompanies,
  type ConsentFor,
  type ConsentWording,
  type ErrorAnswer,
  type PersonAnswer,
  type PlaceAnswer,
  type PlaceList,
  type PlacesAnswer,
} from '@unlisted/core';
import { versionIfSeen, versionOnPage } from '../../server/based-on.js';
import type { Sent } from '../../server/send.js';
import { useSaving, useServer } from '../../server/use-server.js';
import type { Failure } from '../../ui/index.js';
import {
  placeKey,
  profileFrom,
  typedFrom,
  withCountry,
  withRegion,
  type Typed,
} from './details.js';
import { texts } from './texts.js';

/** What has to be shown apart from the fields. */
export type Asking =
  | { readonly what: 'place'; readonly unclear: 'country' | 'region' }
  | { readonly what: 'take-back' }
  | { readonly what: 'changed-since' }
  | { readonly what: 'already-added'; readonly id: string };

type FieldName = keyof Typed;
export type Errors = Readonly<Partial<Record<FieldName, string>>>;

export interface AboutProps {
  /** Undefined for somebody new. */
  readonly personId: string | undefined;
  /** As the server has them. Undefined for somebody new, and when the details cannot be read. */
  readonly person: PersonAnswer | undefined;
  readonly places: PlacesAnswer;
  readonly wordings: Readonly<Record<ConsentFor, ConsentWording>>;
  readonly forOther: boolean;
  readonly onSaved: (person: PersonAnswer) => void;
  /** These choices went back to the fewest companies, because the place is another one. */
  readonly onBackToFewest: (settings: readonly AddsCompanies[]) => void;
  readonly onWordingChanged: () => void;
}

/** What somebody has said yes to in a question before it was saved. */
export interface Yes {
  /** The place is right, although it is not a known one. */
  readonly place?: boolean;
  /** The agreement is taken back. */
  readonly takeBack?: boolean;
}

export interface About {
  readonly places: PlacesAnswer;
  readonly list: PlaceList;
  /** The place that the fields say now. */
  readonly place: PlaceAnswer | undefined;
  readonly typed: Typed;
  readonly errors: Errors;
  /** Goes up each time that fields turned out wrong after somebody pressed "Save". */
  readonly refusals: number;
  /** For somebody else than whoever fills it in, which the words depend on. */
  readonly forOther: boolean;
  readonly mayAgree: boolean;
  readonly givenFor: ConsentFor;
  readonly wording: ConsentWording;
  readonly isAgreed: boolean;
  /** There was a yes, and it was for something else than what stands here now. */
  readonly isStale: boolean;
  /** The server has another text than the one that was on the page. */
  readonly newWording: boolean;
  /** The yes that counts was given to an older text. Whether it still counts is not for this page. */
  readonly isOlderWording: boolean;
  /** Done is only what the server has. */
  readonly isDetailsDone: boolean;
  readonly isAgreementDone: boolean;
  readonly isChanged: boolean;
  readonly isUnsaved: boolean;
  /** The server has something that cannot be read. */
  readonly isDamaged: boolean;
  readonly setUp: PersonAnswer['setUp'];
  readonly startingSet: PersonAnswer['startingSet'];
  readonly workContacts: boolean;
  readonly saving: boolean;
  /** The newest details are on their way. */
  readonly loadingNewest: boolean;
  /** What came of saving. */
  readonly said: readonly string[];
  readonly failure:
    { readonly failure: Failure; readonly title: string; readonly text?: string } | undefined;
  readonly asking: Asking | undefined;
  readonly change: (part: Partial<Typed>) => void;
  readonly changeCountry: (country: string) => void;
  readonly changeRegion: (region: string) => void;
  readonly chooseFor: (whose: ConsentFor) => void;
  readonly agree: (yes: boolean) => void;
  readonly save: (yes?: Yes) => void;
  readonly stopAsking: () => void;
  /** Puts them in place of what stands in the fields, and then does `onThere`. */
  readonly loadNewest: (onThere: () => void) => void;
}

/** What the two parts "About you" and "Your agreement" hold, and how both are saved with one button. */
export function useAbout(props: AboutProps): About {
  const { personId, person, places, wordings, forOther, onSaved } = props;
  const server = useServer();
  const { saving: busy, failure, save: work, forget } = useSaving();
  const [isLoad, setIsLoad] = useState(false);
  const list = useMemo(() => placeListOf(places), [places]);
  const [changed, setChanged] = useState<Typed>();
  const [errors, setErrors] = useState<Errors>({});
  const [refusals, setRefusals] = useState(0);
  const [failed, setFailed] = useState<string>();
  const [asking, setAsking] = useState<Asking>();
  const [said, setSaid] = useState<readonly string[]>([]);
  const [newWording, setNewWording] = useState(false);

  const stored = typedFrom(person, list);
  const typed = changed ?? stored;
  const isChanged = isAnother(typed, stored);
  const checked = checkProfile(profileFrom(typed, list), list);

  const place = places.places.find((known) => known.place === placeKey(typed, list));

  const mayAgree = person === undefined || person.mayDo === 'everything';
  const storedFor = person?.givenFor ?? (forOther ? 'guardian' : 'self');
  const [chosenFor, setChosenFor] = useState<ConsentFor>();
  const givenFor = chosenFor ?? storedFor;
  /** What the tick was for. It counts only while that is still what stands on the page. */
  const subject = JSON.stringify([givenFor, wordings[givenFor].id, { ...typed, displayName: '' }]);
  /** An earlier yes ticks the box only for the text that it was given to. */
  const isToThisWording = person?.hasConsent === true && isNewest(person, wordings);
  const storedSubject =
    person?.hasConsent === true
      ? JSON.stringify([storedFor, person.wordingId, { ...stored, displayName: '' }])
      : undefined;
  const isOlderWording = person?.hasConsent === true && !isToThisWording;
  const [tick, setTick] = useState<{ readonly for: string | undefined }>();
  const tickedFor = tick === undefined ? storedSubject : tick.for;
  const isAgreed = tickedFor === subject;

  const startOver = useCallback(() => {
    forget();
    setFailed(undefined);
    setAsking(undefined);
    setSaid([]);
  }, [forget]);

  const change = (part: Partial<Typed>) => {
    startOver();
    setChanged((before) => ({ ...(before ?? stored), ...part }));
    const isPlace = 'country' in part || 'region' in part || 'place' in part;
    const gone = [...Object.keys(part), ...(isPlace ? ['country', 'region', 'place'] : [])];
    // Which addresses there are decides whether one of them may be left out.
    if ('others' in part) gone.push('replyOnly');
    setErrors((before) =>
      Object.fromEntries(Object.entries(before).filter(([name]) => !gone.includes(name))),
    );
  };

  /** Says at its field what is wrong. Something that belongs to no field stays a failure. */
  const showProblems = (problems: ErrorAnswer['problems']): boolean => {
    const found = errorsFrom(problems ?? []);
    setErrors(found);
    const isAny = Object.keys(found).length > 0;
    if (isAny) setRefusals((before) => before + 1);
    return isAny;
  };

  /** What to do about a no. Undefined when the page says it by itself. */
  const refused = (sent: Extract<Sent<unknown>, { ok: false }>, what: string) => {
    const { error } = sent;
    if (showProblems(error?.problems)) return undefined;
    switch (error?.reason) {
      case 'confirm-place':
        setAsking({ what: 'place', unclear: error.details.unclear });
        return undefined;
      case 'changed-since':
        setAsking({ what: 'changed-since' });
        return undefined;
      case 'already-added':
        setAsking({ what: 'already-added', id: error.details.id });
        return undefined;
      case 'wording-changed':
        setNewWording(true);
        setTick({ for: undefined });
        props.onWordingChanged();
        return undefined;
      default:
        setFailed(what);
        return sent.failure;
    }
  };

  const saveAll = async (yes: Yes): Promise<Failure | undefined> => {
    if (!checked.ok) {
      showProblems(checked.problems);
      return undefined;
    }
    const details = checked.profile;
    const displayName = typed.displayName.trim() === '' ? details.name : typed.displayName.trim();
    const placeConfirmed = yes.place === true ? { placeConfirmed: true } : {};
    const outcome: string[] = [];
    let now = person;
    /**
     * The person is on the page as the server has them now, whatever comes next. Not if somebody else has
     * changed the details: the next save would write over those, and a yes would be for them.
     */
    const store = (saved: PersonAnswer): boolean => {
      if (versionIfSeen(saved, details) === undefined) {
        // Somebody new has to be known from now on, or they would be added again.
        if (personId === undefined) onSaved(saved);
        setAsking({ what: 'changed-since' });
        return false;
      }
      now = saved;
      onSaved(saved);
      return true;
    };

    if (now?.details === undefined || !isSameProfile(now.details, details)) {
      const id = now?.id ?? personId;
      const sent =
        id === undefined
          ? await server.send(ROUTES.addPerson, {
              body: { displayName, details, ...placeConfirmed },
            })
          : await server.send(ROUTES.saveDetails, {
              params: { personId: id },
              body: { basedOn: versionOnPage(person), details, ...placeConfirmed },
            });
      if (!sent.ok) return refused(sent, texts.notSaved);
      if (!store(sent.answer.person)) return undefined;
      const { backToFewest, person: moved } = sent.answer;
      if (backToFewest.length > 0) {
        // The sellers of work contacts add nobody without all the others, so nothing is asked about them.
        const isMoreThere = moved.hasLetters && backToFewest.includes('startingSet');
        outcome.push(
          !mayAgree
            ? texts.backToFewestForOwner
            : isMoreThere
              ? texts.backToFewest
              : texts.backToFewestNoneThere,
        );
        props.onBackToFewest(backToFewest);
      }
      if (sent.answer.mustAgreeAgain && !mayAgree) outcome.unshift(texts.savedForOwner);
    }
    if (now === undefined) return undefined;
    const params = { personId: now.id };
    if (now.displayName !== displayName) {
      const sent = await server.send(ROUTES.saveChoices, { params, body: { displayName } });
      if (!sent.ok) return refused(sent, texts.notSaved);
      if (!store(sent.answer.person)) return undefined;
    }

    const isGiven = now.hasConsent && now.givenFor === givenFor && isNewest(now, wordings);
    // The box is empty because there is a newer text, and nobody has touched it.
    const isLeftEmpty = isOlderWording && tick === undefined && chosenFor === undefined;
    if (mayAgree && isAgreed && !isGiven) {
      const basedOn = versionIfSeen(now, details);
      // Without a tick on this page the box only shows an earlier yes, which somebody has ended since.
      if (basedOn === undefined || tick === undefined) {
        setAsking({ what: 'changed-since' });
        return undefined;
      }
      const wordingId = wordings[givenFor].id;
      const sent = await server.send(ROUTES.agree, {
        params,
        body: { wordingId, givenFor, basedOn },
      });
      if (!sent.ok) return refused(sent, texts.notAgreedNow);
      if (!store(sent.answer)) return undefined;
      setNewWording(false);
    } else if (mayAgree && !isAgreed && now.hasConsent && !isLeftEmpty) {
      if (yes.takeBack !== true) {
        setAsking({ what: 'take-back' });
        return undefined;
      }
      const sent = await server.send(ROUTES.takeBackConsent, { params });
      if (!sent.ok) return refused(sent, texts.notTakenBack);
      if (!store(sent.answer)) return undefined;
    }

    // What was typed while this was going on stays.
    setChanged((before) => (before === changed ? undefined : before));
    setTick((before) => (before === tick ? undefined : before));
    setChosenFor((before) => (before === chosenFor ? undefined : before));
    if (!outcome.includes(texts.savedForOwner)) {
      outcome.unshift(
        !mayAgree || (now.hasConsent && !isNewest(now, wordings))
          ? texts.saved
          : now.hasConsent
            ? texts.savedAgreed
            : texts.savedNotAgreed,
      );
    }
    setSaid(outcome);
    return undefined;
  };

  const askNewest = async (onThere: () => void): Promise<Failure | undefined> => {
    if (personId === undefined) return undefined;
    const sent = await server.send(ROUTES.person, { params: { personId } });
    if (!sent.ok) return sent.failure;
    startOver();
    setErrors({});
    setChanged(undefined);
    setTick(undefined);
    setChosenFor(undefined);
    onSaved(sent.answer);
    onThere();
    return undefined;
  };

  return {
    places,
    list,
    place,
    typed,
    errors,
    refusals,
    forOther,
    mayAgree,
    givenFor,
    wording: wordings[givenFor],
    isAgreed,
    isStale: tickedFor !== undefined && !isAgreed,
    newWording,
    isOlderWording,
    isDetailsDone: person?.details !== undefined && checked.ok && !isChanged,
    isAgreementDone: person?.hasConsent === true && isAgreed,
    isChanged,
    isUnsaved: isChanged || isAgreed !== isToThisWording,
    isDamaged: personId !== undefined && person === undefined,
    setUp: person?.setUp ?? 'details',
    startingSet: person?.startingSet ?? 'people-search',
    workContacts: person?.workContacts ?? false,
    saving: busy && !isLoad,
    loadingNewest: busy && isLoad,
    said,
    failure:
      failure === undefined
        ? undefined
        : isLoad
          ? { failure, title: texts.notLoaded, text: texts.notLoadedText }
          : { failure, title: failed ?? texts.notSaved },
    asking,
    change,
    changeCountry: (country: string) => {
      change(withCountry(typed, country));
    },
    changeRegion: (region: string) => {
      change(withRegion(typed, region, list));
    },
    chooseFor: (whose: ConsentFor) => {
      startOver();
      setChosenFor(whose);
    },
    agree: (yes: boolean) => {
      startOver();
      setTick({ for: yes ? subject : undefined });
    },
    save: (yes = {}) => {
      startOver();
      setErrors({});
      work(() => {
        setIsLoad(false);
        return saveAll(yes);
      });
    },
    stopAsking: () => {
      setAsking(undefined);
    },
    loadNewest: (onThere) => {
      work(() => {
        setIsLoad(true);
        return askNewest(onThere);
      });
    },
  };
}

/** Whether the yes that counts was given to the text that is on the page now. */
const isNewest = (
  { givenFor, wordingId }: PersonAnswer,
  wordings: AboutProps['wordings'],
): boolean => givenFor !== undefined && wordingId === wordings[givenFor].id;

const isAnother = (some: Typed, other: Typed): boolean =>
  (Object.keys(some) as FieldName[]).some((name) => some[name] !== other[name]);

const FIELDS: Readonly<Record<string, FieldName>> = {
  name: 'name',
  email: 'email',
  otherEmails: 'others',
  replyOnly: 'replyOnly',
  city: 'city',
  region: 'region',
  country: 'country',
  place: 'place',
  displayName: 'displayName',
};

/** By our own fields. The server names them as they were sent, such as `details.otherEmails.0`. */
function errorsFrom(problems: NonNullable<ErrorAnswer['problems']>): Errors {
  const found: Partial<Record<FieldName, string>> = {};
  for (const { field, message } of problems) {
    const name = FIELDS[field.replace(/^details\./, '').replace(/\.\d+$/, '')];
    if (name !== undefined) found[name] ??= withoutFieldName(message);
  }
  return found;
}
