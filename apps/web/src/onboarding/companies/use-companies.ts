import { useState } from 'react';
import {
  ROUTES,
  addsCompanies,
  countMoreCompanies,
  type AddsCompanies,
  type PersonAnswer,
  type PlacesAnswer,
  type Reach,
} from '@unlisted/core';
import { versionIfSeen, versionOnPage } from '../../server/based-on.js';
import { useSaving, useServer } from '../../server/use-server.js';
import type { Failure } from '../../ui/index.js';

/** A choice that needs a yes with the number of companies. */
interface Asking {
  readonly wanted: Partial<Reach>;
  /** The person moved, and the choice was the one of before. */
  readonly isAfterMove: boolean;
  /** The server has counted another number than this page. */
  readonly counted?: number;
}

export interface CompaniesPart {
  /** Undefined while the details are not saved. */
  readonly person: PersonAnswer | undefined;
  readonly place: PlacesAnswer['places'][number] | undefined;
  readonly mayChooseMore: boolean;
  /** What the page shows as chosen, also while it asks. */
  readonly shown: Reach;
  readonly asking:
    | {
        readonly settings: readonly AddsCompanies[];
        readonly companies: number;
        readonly isAfterMove: boolean;
        readonly isNewNumber: boolean;
      }
    | undefined;
  /** How many the work contacts add now. Undefined while only people-search sites get letters. */
  readonly addedByWorkContacts: number | undefined;
  readonly saving: boolean;
  readonly isSaved: boolean;
  readonly failure: Failure | undefined;
  /** The answer got lost, and the server could not be asked what is so. */
  readonly isUnknown: boolean;
  readonly changedSince: boolean;
  readonly choose: (wanted: Partial<Reach>) => void;
  readonly yes: () => void;
  readonly no: () => void;
  /** After a move: asks again for these. */
  readonly askAgain: (settings: readonly AddsCompanies[]) => void;
  /** After the newest details came. */
  readonly startOver: () => void;
}

/** What the part "Which companies" holds. Fewer are saved at once. More need a yes to their number. */
export function useCompanies(props: {
  readonly person: PersonAnswer | undefined;
  readonly places: PlacesAnswer;
  readonly onSaved: (person: PersonAnswer) => void;
}): CompaniesPart {
  const { places, onSaved } = props;
  const person = props.person?.details === undefined ? undefined : props.person;
  const server = useServer();
  const { saving, failure, save, forget } = useSaving();
  const [asks, setAsks] = useState<Asking>();
  const [isSaved, setIsSaved] = useState(false);
  const [isUnknown, setIsUnknown] = useState(false);
  const [changedSince, setChangedSince] = useState(false);

  const place = places.places.find((known) => known.place === person?.details?.place);
  const mayChooseMore = person?.mayDo === 'everything';
  const now: Reach = {
    startingSet: person?.startingSet ?? 'people-search',
    workContacts: person?.workContacts ?? false,
  };
  const more = (wanted: Partial<Reach>): number =>
    place === undefined ? 0 : countMoreCompanies(place.companies, now, wanted);
  // From what the server has now, because a move changes the person and the number at once.
  const settings = asks === undefined ? [] : addsCompanies(now, asks.wanted);
  const companies = asks === undefined ? 0 : (asks.counted ?? more(asks.wanted));
  // Only the owner can say yes. After a move to a place where it adds nobody there is nothing to ask.
  const isAsking =
    asks !== undefined &&
    mayChooseMore &&
    settings.length > 0 &&
    !(asks.isAfterMove && companies === 0);

  const startOver = () => {
    forget();
    setAsks(undefined);
    setIsSaved(false);
    setIsUnknown(false);
    setChangedSince(false);
  };

  const store = (saved: PersonAnswer) => {
    setAsks(undefined);
    setIsSaved(true);
    onSaved(saved);
  };

  /** Only the answer may have got lost, so the server says what is so. */
  const lookWhatIsSo = async (
    before: PersonAnswer,
    wanted: Partial<Reach>,
    lost: Failure,
  ): Promise<Failure | undefined> => {
    const sent = await server.send(ROUTES.person, { params: { personId: before.id } });
    const { details } = before;
    // Details that somebody else has changed must not come onto the page as if they had been there.
    if (!sent.ok || details === undefined || versionIfSeen(sent.answer, details) === undefined) {
      setIsUnknown(true);
      return lost;
    }
    if (isAnother(sent.answer, wanted)) return lost;
    store(sent.answer);
    return undefined;
  };

  const send = (wanted: Partial<Reach>, isYes: boolean) => {
    if (person === undefined) return;
    save(async () => {
      setIsUnknown(false);
      const sent = await server.send(ROUTES.saveChoices, {
        params: { personId: person.id },
        body: {
          ...wanted,
          ...(isYes
            ? { moreCompanies: { settings, companies, basedOn: versionOnPage(person) } }
            : {}),
        },
      });
      if (sent.ok) {
        store(sent.answer.person);
        return undefined;
      }
      if (sent.error === undefined) return lookWhatIsSo(person, wanted, sent.failure);
      switch (sent.error.reason) {
        case 'confirm-more-companies':
          setAsks({ wanted, isAfterMove: false, counted: sent.error.details.companies });
          return undefined;
        case 'changed-since':
          setAsks(undefined);
          setChangedSince(true);
          return undefined;
        default:
          return sent.failure;
      }
    });
  };

  return {
    person,
    place,
    mayChooseMore,
    shown: isAsking && !asks.isAfterMove ? { ...now, ...asks.wanted } : now,
    asking: isAsking
      ? {
          settings,
          companies,
          isAfterMove: asks.isAfterMove,
          isNewNumber: asks.counted !== undefined,
        }
      : undefined,
    addedByWorkContacts:
      place === undefined || now.startingSet !== 'all'
        ? undefined
        : place.companies.allWithWorkContacts - place.companies.all,
    saving,
    isSaved,
    failure,
    isUnknown,
    changedSince,
    choose: (wanted) => {
      // While a request is on its way, its answer decides what is there.
      if (saving) return;
      startOver();
      if (addsCompanies(now, wanted).length > 0) setAsks({ wanted, isAfterMove: false });
      else if (isAnother(now, wanted)) send(wanted, false);
    },
    yes: () => {
      if (asks !== undefined) send(asks.wanted, true);
    },
    no: () => {
      if (!saving) startOver();
    },
    askAgain: (lost) => {
      startOver();
      setAsks({
        wanted: {
          ...(lost.includes('startingSet') ? { startingSet: 'all' } : {}),
          ...(lost.includes('workContacts') ? { workContacts: true } : {}),
        },
        isAfterMove: true,
      });
    },
    startOver,
  };
}

const isAnother = (now: Reach, wanted: Partial<Reach>): boolean =>
  (wanted.startingSet ?? now.startingSet) !== now.startingSet ||
  (wanted.workContacts ?? now.workContacts) !== now.workContacts;
