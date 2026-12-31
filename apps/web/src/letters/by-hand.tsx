import { useContext, useState, type ReactElement } from 'react';
import { ROUTES, type LettersToCheck, type WaitingLetterAnswer } from '@unlisted/core';
import { useAccount, useAskAbout } from '../navigation/account.js';
import { pageOf } from '../navigation/people.js';
import { PersonFrame } from '../navigation/person-frame.js';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import {
  Columns,
  OpenPage,
  PageTitle,
  Row,
  RowGroup,
  Said,
  SmallText,
  useNarrow,
} from '../ui/index.js';
import { ByHandSteps } from './by-hand-steps.js';
import { didNotWorkText, partOf } from './letters.js';
import { texts } from './texts.js';

/** The letters that somebody sends from their own mail, and the steps for one of them. */
export function LettersByHand(props: {
  readonly personId: string;
  /** The letter that is open, from the address. */
  readonly open?: string;
}): ReactElement {
  const { personId, open } = props;
  const openPage = useContext(OpenPage);
  const narrow = useNarrow();
  const { peopleChanged } = useAccount();
  const loaded = useAnswer(ROUTES.letters, useAskAbout(personId));
  const [said, setSaid] = useState<string>();
  const list = loaded.state === 'there' ? loaded.answer : undefined;
  const { only, others } = inTwo(list);
  const count = only.length + others.length;
  const letter = [...only, ...others].find((one) => partOf(one) === open);
  const again = () => {
    if (loaded.state !== 'loading') void loaded.again();
  };
  const rows = (letters: readonly WaitingLetterAnswer[]) =>
    letters.map((one) => (
      <Row
        key={partOf(one)}
        compact
        href={pageOf.letterByHand(personId, partOf(one))}
        title={one.company}
        end={didNotWorkText(one)?.end ?? texts.kind[one.kind].one}
        current={one === letter}
      />
    ));
  return (
    <PersonFrame personId={personId} current={pageOf.letters(personId)}>
      {({ mayDo }) => (
        <Columns
          list={
            <>
              <PageTitle
                up={{ href: pageOf.letters(personId), label: texts.toCheck }}
                {...(list === undefined
                  ? {}
                  : { lead: count === 0 ? texts.byHandNoneLead : texts.byHandLead })}
              >
                {list === undefined
                  ? texts.byHandTab
                  : count === 0
                    ? texts.byHandNone
                    : texts.byHandTitle(count)}
              </PageTitle>
              <WhenLoaded from={loaded} what={texts.what}>
                {() => (
                  <>
                    {count === 0 ? null : <SmallText>{texts.byHandLeftOut}</SmallText>}
                    {only.length === 0 ? null : (
                      <RowGroup
                        title={texts.byHandGroup}
                        hint={texts.byHandGroupHint}
                        count={only.length}
                      >
                        {rows(only)}
                      </RowGroup>
                    )}
                    {others.length === 0 ? null : (
                      <RowGroup title={texts.others} hint={texts.othersHint} count={others.length}>
                        {rows(others)}
                      </RowGroup>
                    )}
                  </>
                )}
              </WhenLoaded>
              <Said>{said}</Said>
            </>
          }
          pane={{
            name: texts.chosen,
            back: { href: pageOf.lettersByHand(personId), label: texts.toTheLetters },
            open: open !== undefined,
          }}
        >
          {letter !== undefined ? (
            <>
              <PageTitle>{texts.letterTo(texts.kind[letter.kind].one, letter.company)}</PageTitle>
              {mayDo === 'view' ? (
                <SmallText>{texts.onlyLook}</SmallText>
              ) : (
                <ByHandSteps
                  key={`${partOf(letter)} ${letter.fingerprint}`}
                  personId={personId}
                  letter={letter}
                  onSent={() => {
                    setSaid(texts.noted(letter.company));
                    openPage?.(pageOf.lettersByHand(personId));
                    again();
                    peopleChanged();
                  }}
                  onChanged={again}
                />
              )}
            </>
          ) : open !== undefined && list !== undefined ? (
            <PageTitle lead={texts.goneText}>{texts.gone}</PageTitle>
          ) : narrow || count === 0 ? null : (
            <PageTitle lead={texts.chooseOneText}>{texts.chooseOne}</PageTitle>
          )}
        </Columns>
      )}
    </PersonFrame>
  );
}

/** Those that nobody else sends come first. */
function inTwo(list: LettersToCheck | undefined): {
  readonly only: readonly WaitingLetterAnswer[];
  readonly others: readonly WaitingLetterAnswer[];
} {
  const letters = list?.letters ?? [];
  return {
    only: letters.filter(({ byHandOnly }) => byHandOnly),
    others: letters.filter(({ byHandOnly }) => !byHandOnly),
  };
}
