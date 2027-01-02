import { useEffect, type ReactElement, type ReactNode } from 'react';
import type { PersonLine } from '@unlisted/core';
import { UnknownPage } from '../pages/unknown-page.js';
import { Frame, type OtherPerson } from '../ui/index.js';
import { useAccount } from './account.js';
import { ADD_PERSON, ownPerson, pageOf } from './people.js';
import { footOf, placesOf, type Known } from './places.js';
import { texts } from './texts.js';

/**
 * The frame of every page of a person: the menu, and the other people. It shows its content only for
 * somebody whom this account can see. For any other id the page does not exist, and which of the two it
 * is stays unsaid.
 */
export function PersonFrame(props: {
  readonly personId: string;
  /** The address of the place in the menu that this page belongs to. */
  readonly current: string;
  readonly known?: Known | undefined;
  readonly children: (person: PersonLine) => ReactNode;
}): ReactElement {
  const { people } = useAccount();
  const person = people.find(({ id }) => id === props.personId);
  if (person === undefined) return <UnknownPage />;
  return (
    <FrameOf person={person} current={props.current} known={props.known}>
      {props.children(person)}
    </FrameOf>
  );
}

/** The frame of a page that is about no person of this account. The menu is that of the start page. */
export function OwnFrame(props: {
  readonly current: string;
  readonly children: ReactNode;
}): ReactElement {
  const { people } = useAccount();
  return <FrameOf person={ownPerson(people) ?? people[0]} {...props} />;
}

function FrameOf(props: {
  /** Undefined for an account that can see nobody yet. */
  readonly person: PersonLine | undefined;
  readonly current: string;
  readonly known?: Known | undefined;
  readonly children: ReactNode;
}): ReactElement {
  const { who, people, unreadable, unread, lookForMessages } = useAccount();
  const { person } = props;
  useEffect(lookForMessages, [lookForMessages]);
  const others: readonly OtherPerson[] = [
    ...people
      .filter((other) => other !== person)
      .map((other) => ({
        href: pageOf.overview(other.id),
        name: other.displayName,
        says: whatNext(other),
      })),
    ...unreadable.map((id) => ({
      href: pageOf.setUp(id),
      name: texts.damagedName,
      says: texts.damagedSays,
    })),
  ];
  return (
    <Frame
      person={
        person === undefined
          ? { name: who.displayName, role: texts.nobodyYet }
          : { name: person.displayName, role: roleOf(person, people) }
      }
      others={others}
      addPerson={ADD_PERSON}
      places={person === undefined ? [] : placesOf(person, props.known)}
      foot={footOf(who, unread)}
      current={props.current}
    >
      {props.children}
    </Frame>
  );
}

function roleOf(person: PersonLine, people: readonly PersonLine[]): string {
  if (person.mayDo === 'view') return texts.roleLooks;
  if (person.mayDo === 'manage') return texts.roleHelps;
  return person === ownPerson(people) ? texts.roleOwn : texts.roleLookedAfter;
}

function whatNext({ mayDo, setUp, needsYou }: PersonLine): string {
  if (mayDo === 'view') return texts.onlyToLook;
  if (setUp !== 'none') return texts.notSetUp;
  return needsYou === 0 ? texts.nothingToDo : texts.needsYou(needsYou);
}
