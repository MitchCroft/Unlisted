import type { ReactElement } from 'react';
import { LetterSheet, Told } from '../../ui/index.js';
import { otherEmails } from './details.js';
import { aboutTexts, texts } from './texts.js';
import type { About } from './use-about.js';

/**
 * What the letters will tell about the person, while it is typed. The marked words are what companies learn.
 * It is a picture of the letter and not the letter: upstream writes that, and somebody reads it first.
 */
export function LetterSoFar({ about }: { readonly about: About }): ReactElement {
  const { typed, place, setUp, isAgreed, forOther } = about;
  const words = forOther ? aboutTexts.them : aboutTexts.you;
  const [name, email, city, region, country] = [
    typed.name,
    typed.email,
    typed.city,
    typed.region,
    typed.country,
  ].map((text) => text.trim()) as [string, string, string, string, string];
  const others = otherEmails(typed);
  const isApart = typed.replyOnly && others.length > 0;
  const addresses = isApart ? others : [email, ...others];
  const where = city === '' ? '' : [city, region, country].filter((part) => part !== '').join(', ');
  const isConnected = !['details', 'consent', 'mailbox'].includes(setUp);
  const count = place?.hasLetters === true ? countOf(about, place.companies) : undefined;
  return (
    <>
      <LetterSheet
        facts={[
          {
            name: texts.from,
            value: (
              <>
                <Told value={email} missing={words.letterAddress} />{' '}
                {isConnected ? null : <small>{texts.notConnected}</small>}
              </>
            ),
          },
          {
            name: texts.to,
            value: (
              <>
                <b>{count === undefined ? texts.someCompanies : texts.aboutCompanies(count)}</b>{' '}
                <small>{texts.perWeek}</small>
              </>
            ),
          },
          { name: texts.whenGoes, value: words.goes },
        ]}
      >
        <p>
          {texts.iAm} <Told value={name} missing={words.letterName} />. {texts.ownRequest}
        </p>
        <p>
          <em>{texts.between}</em>
        </p>
        <p>{texts.details}</p>
        <ul>
          <li>
            {texts.fullName} <Told value={name} missing={words.letterName} />
          </li>
          {addresses.map((address, at) => (
            <li key={at}>
              {at === 0 ? texts.emailAddress : texts.otherAddress}{' '}
              <Told value={address} missing={words.letterAddress} />
            </li>
          ))}
          <li>
            {texts.location} <Told value={where} missing={words.letterTown} />
          </li>
        </ul>
        {isApart ? (
          <p>
            {texts.writingFrom} <Told value={email} missing={words.letterAddress} />,{' '}
            {texts.onlyForRequests}
          </p>
        ) : null}
        <p>
          <Told value={isAgreed ? name : ''} missing={texts.notAgreed} />
        </p>
      </LetterSheet>
      <p>{words.never}</p>
    </>
  );
}

const countOf = (
  { startingSet, workContacts }: Pick<About, 'startingSet' | 'workContacts'>,
  counts: { peopleSearch: number; all: number; allWithWorkContacts: number },
): number =>
  startingSet === 'people-search'
    ? counts.peopleSearch
    : workContacts
      ? counts.allWithWorkContacts
      : counts.all;
