import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  FIELD_NAMES,
  ROUTES,
  type ConsentWording,
  type PersonAnswer,
  type PlacesAnswer,
  type KeptFor,
  type ReplyTexts,
} from '@unlisted/core';
import { ACCOUNT } from '../auth/address.js';
import { texts as authTexts } from '../auth/texts.js';
import { useAccount } from '../navigation/account.js';
import { MAILBOX_PART, isOwner, ownPerson, pageOf } from '../navigation/people.js';
import { PersonFrame } from '../navigation/person-frame.js';
import { UnknownPage } from '../pages/unknown-page.js';
import { useUnsaved } from '../pages/unsaved.js';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { AppLink, Columns, PageTitle, StepsFrame, type Step } from '../ui/index.js';
import { AboutYou } from './about/about-you.js';
import { Agreement } from './about/agreement.js';
import { LetterSoFar } from './about/letter.js';
import { OldTexts } from './about/old-texts.js';
import { Saving } from './about/saving.js';
import { aboutTexts } from './about/texts.js';
import { useAbout } from './about/use-about.js';
import { Alerts, goesOutside } from './alerts/alerts.js';
import { texts as alertsTexts } from './alerts/texts.js';
import { texts as companiesTexts } from './companies/texts.js';
import { useCompanies } from './companies/use-companies.js';
import { WhichCompanies } from './companies/which-companies.js';
import { mailboxTexts } from './mailbox/texts.js';
import { useMailbox } from './mailbox/use-mailbox.js';
import { YourMailbox } from './mailbox/your-mailbox.js';
import { Start } from './start/start.js';
import { texts as startTexts } from './start/texts.js';
import { whatIsMissing } from './start/what-is-missing.js';
import { texts } from './texts.js';

/** Somebody new. The first one whom an account adds is usually themselves. */
export function NewSetUp(): ReactElement {
  const { people } = useAccount();
  // As it was when the page was opened: the new person is among them as soon as they are saved.
  const [forOther] = useState(() => people.some(isOwner));
  const [canGoBack] = useState(() => people.length > 0);
  return (
    <SetUp
      asked={undefined}
      forOther={forOther}
      title={forOther ? texts.titleOther : texts.title}
      canGoBack={canGoBack}
    />
  );
}

/** Somebody who is there already. Their details and the agreement can be changed here at any time. */
export function SetUpOf({ personId }: { readonly personId: string }): ReactElement {
  const { people, unreadable } = useAccount();
  const person = people.find(({ id }) => id === personId);
  if (person === undefined && !unreadable.includes(personId)) return <UnknownPage />;
  if (person?.mayDo === 'view') {
    return (
      <PersonFrame personId={personId} current={pageOf.setUp(personId)}>
        {({ displayName }) => (
          <Columns
            list={<PageTitle lead={texts.onlyLook}>{texts.titleOf(displayName)}</PageTitle>}
          />
        )}
      </PersonFrame>
    );
  }
  const isOwn = person !== undefined && person === ownPerson(people);
  return (
    <SetUp
      asked={personId}
      forOther={!isOwn}
      title={
        isOwn
          ? texts.title
          : person === undefined
            ? texts.titleDamaged
            : texts.titleOf(person.displayName)
      }
      canGoBack
    />
  );
}

const ABOUT = 'about-you';
const AGREEMENT = 'your-agreement';
const MAILBOX = MAILBOX_PART;
const COMPANIES = 'which-companies';
const ALERTS = 'checking-and-alerts';
const START = 'start';
const PARTS: readonly string[] = [ABOUT, AGREEMENT, MAILBOX, COMPANIES, ALERTS, START];

/** While it loads there is nothing to choose from. */
const NO_PLACES: PlacesAnswer = { places: [], countries: [], regions: [] };
const NO_WORDING: ConsentWording = { id: '', points: [], yes: '' };

/**
 * One page with all parts of the set-up, and beside it the letter that comes out of them. A part is a
 * `StepPart` and a line in `steps`. The first two are one form. Each of the others saves by itself, for
 * somebody whose details are saved, except for the one about messages: those go to whoever is signed in,
 * so they need no details, and nothing waits for them.
 */
function SetUp(props: {
  /** Undefined for somebody new. */
  readonly asked: string | undefined;
  readonly forOther: boolean;
  readonly title: string;
  readonly canGoBack: boolean;
}): ReactElement {
  const { asked, forOther, title, canGoBack } = props;
  const { peopleChanged } = useAccount();
  const [saved, setSaved] = useState<PersonAnswer>();
  const personId = asked ?? saved?.id;

  const loaded = useAnswer(
    ROUTES.person,
    asked === undefined ? undefined : { params: { personId: asked } },
  );
  const places = useAnswer(ROUTES.places, {});
  const self = useAnswer(ROUTES.consentWording, { query: { givenFor: 'self' } });
  const guardian = useAnswer(ROUTES.consentWording, { query: { givenFor: 'guardian' } });

  const isDamaged = loaded.state === 'failed' && loaded.error?.reason === 'unreadable';
  const needed = [
    ...(asked === undefined || isDamaged || saved !== undefined ? [] : [loaded]),
    places,
    self,
    guardian,
  ];
  const waitsFor =
    needed.find(({ state }) => state === 'failed') ??
    needed.find(({ state }) => state === 'loading');

  /** Chosen on this page. An answer to another part can be older than that, so this one counts. */
  const [replyTexts, setReplyTexts] = useState<ReplyTexts>();
  const [textsKeptFor, setTextsKeptFor] = useState<KeptFor>();
  const stored = saved ?? (loaded.state === 'there' ? loaded.answer : undefined);
  const person = useMemo(
    () =>
      stored && {
        ...stored,
        ...(replyTexts === undefined ? {} : { replyTexts }),
        ...(textsKeptFor === undefined ? {} : { textsKeptFor }),
      },
    [stored, replyTexts, textsKeptFor],
  );
  const known = places.state === 'there' ? places.answer : NO_PLACES;
  const store = (now: PersonAnswer) => {
    setSaved(now);
    peopleChanged();
  };
  const channels = useAnswer(ROUTES.channels, {});
  const mailbox = useMailbox(person);
  const companies = useCompanies({ person, places: known, onSaved: store });
  const about = useAbout({
    personId,
    person,
    places: known,
    wordings: {
      self: self.state === 'there' ? self.answer : NO_WORDING,
      guardian: guardian.state === 'there' ? guardian.answer : NO_WORDING,
    },
    forOther,
    onSaved: store,
    onBackToFewest: companies.askAgain,
    onWordingChanged: () => {
      if (self.state === 'there') void self.again();
      if (guardian.state === 'there') void guardian.again();
    },
  });
  const isLoaded = waitsFor === undefined;
  useUnsaved(isLoaded && (about.isUnsaved || mailbox.isUnsaved));

  // A link from another page can lead to one of the parts, which are not there before everything is loaded.
  const isAtPart = useRef(false);
  useEffect(() => {
    if (!isLoaded || isAtPart.current) return;
    isAtPart.current = true;
    const place = window.location.hash.slice(1);
    if (PARTS.includes(place)) document.getElementById(place)?.focus();
  }, [isLoaded]);

  // Whoever cannot see the page would not know which field is wrong, or that one is.
  const form = useRef<HTMLFormElement>(null);
  const { refusals } = about;
  useEffect(() => {
    if (refusals === 0) return;
    const wrong = form.current?.querySelector<HTMLElement>('[aria-invalid]');
    const closed = wrong?.closest('details');
    if (closed) closed.open = true;
    wrong?.focus();
  }, [refusals]);

  const isThere = person?.details !== undefined;
  const steps: readonly Step[] = [
    {
      id: ABOUT,
      title: (forOther ? aboutTexts.them : aboutTexts.you).title,
      done: isLoaded && about.isDetailsDone,
      says: says(isLoaded && about.isDetailsDone, about.isChanged),
    },
    {
      id: AGREEMENT,
      title: FIELD_NAMES.consent,
      done: isLoaded && about.isAgreementDone,
      says: says(isLoaded && about.isAgreementDone, isLoaded && about.isAgreed),
    },
    {
      id: MAILBOX,
      title: (forOther ? mailboxTexts.them : mailboxTexts.you).title,
      done: isLoaded && mailbox.isDone,
      says:
        mailbox.mailbox?.test.state === 'running' && !mailbox.isDone
          ? texts.beingTested
          : says(isLoaded && mailbox.isDone, mailbox.isUnsaved || mailbox.isReady),
    },
    {
      id: COMPANIES,
      title: companiesTexts.title,
      done: isLoaded && isThere && companies.asking === undefined,
      says: says(isLoaded && isThere && companies.asking === undefined, isThere),
    },
    {
      id: ALERTS,
      title: alertsTexts.title,
      // Without messages outside the app there is nothing left to do here either, once the set-up is over.
      done: goesOutside(channels) || person?.setUp === 'none',
      says: goesOutside(channels) ? texts.done : alertsTexts.optional,
    },
    {
      id: START,
      title: startTexts.title,
      done: person?.setUp === 'none',
      ...(person?.setUp === 'none' ? { says: texts.done } : {}),
    },
  ];
  // Somebody who leaves out what is optional has still done everything.
  const counted = steps.filter(({ id }) => id !== ALERTS);
  const back =
    personId === undefined
      ? canGoBack
        ? { href: '/', label: texts.goBackWithout }
        : { href: ACCOUNT, label: authTexts.account }
      : { href: pageOf.overview(personId), label: texts.toOverview };

  return (
    <StepsFrame
      name={texts.parts}
      steps={steps}
      count={texts.count(counted.filter(({ done }) => done).length, counted.length)}
      foot={texts.foot}
      beside={{
        title: texts.letter,
        show: texts.seeLetter,
        back: texts.backToForm,
        content: isLoaded ? (
          <LetterSoFar
            about={about}
            from={
              mailbox.how === 'by-hand' ? 'byHand' : mailbox.isDone ? 'connected' : 'notConnected'
            }
          />
        ) : null,
      }}
    >
      <PageTitle
        lead={asked === undefined && forOther ? texts.leadOther : texts.lead(counted.length)}
      >
        {title}
      </PageTitle>
      <AppLink href={back.href}>{back.label}</AppLink>
      {isLoaded ? (
        <>
          <form
            ref={form}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              about.save();
            }}
          >
            <AboutYou id={ABOUT} number={1} about={about} />
            <Agreement id={AGREEMENT} number={2} about={about} />
            <Saving about={about} top={ABOUT} />
          </form>
          {person?.details === undefined ? null : (
            <OldTexts key={person.id} person={person} forOther={forOther} />
          )}
          <YourMailbox
            id={MAILBOX}
            number={3}
            part={mailbox}
            forOther={forOther}
            isThere={isThere}
            isFinished={person?.setUp === 'none'}
            person={person}
            onTextsSaved={setReplyTexts}
            onKeptForSaved={setTextsKeptFor}
          />
          <WhichCompanies
            id={COMPANIES}
            number={4}
            part={companies}
            forOther={forOther}
            loadNewest={about.loadNewest}
            notLoaded={about.failure?.failure}
          />
          <Alerts id={ALERTS} number={5} forOther={forOther} channels={channels} />
          <Start
            id={START}
            number={6}
            person={person}
            byHand={mailbox.how === 'by-hand'}
            missing={whatIsMissing({
              about,
              mailbox,
              companies,
              parts: { about: ABOUT, agreement: AGREEMENT, mailbox: MAILBOX, companies: COMPANIES },
            })}
            onFinished={store}
          />
        </>
      ) : (
        <WhenLoaded<unknown> from={waitsFor} what={texts.theDetails}>
          {() => null}
        </WhenLoaded>
      )}
    </StepsFrame>
  );
}

const says = (isDone: boolean, isWaiting: boolean): string =>
  isDone ? texts.done : isWaiting ? texts.notSaved : texts.toDo;
