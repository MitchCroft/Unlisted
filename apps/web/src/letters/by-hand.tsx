import { useContext, type ReactElement, type ReactNode } from 'react';
import { ROUTES, type WaitingLetterAnswer } from '@unlisted/core';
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
  Rows,
  Said,
  SmallText,
  useNarrow,
  useSaid,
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
  const [said, say] = useSaid();
  const list = loaded.state === 'there' ? loaded.answer : undefined;
  const letters = (list?.letters ?? []).filter(({ notCovered }) => notCovered !== true);
  const count = letters.length;
  const letter = letters.find((one) => partOf(one) === open);
  const again = () => {
    if (loaded.state !== 'loading') void loaded.again();
  };
  const rows = (those: readonly WaitingLetterAnswer[], saysNotChecked = false) =>
    those.map((one) => {
      const kind = texts.kind[one.kind].one;
      const undone = didNotWorkText(one)?.end;
      return (
        <Row
          key={partOf(one)}
          compact
          href={pageOf.letterByHand(personId, partOf(one))}
          title={one.company}
          {...(saysNotChecked && one.byHandOnly ? { text: texts.notChecked } : {})}
          end={undone === undefined ? kind : texts.kindAnd(kind, undone)}
          current={one === letter}
        />
      );
    });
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
                    {count === 0 ? null : list?.hasMailbox === true ? (
                      <WhoCanSend
                        letters={letters}
                        hasToPass={list.whyNotSend === 'mailbox-not-ready'}
                        rows={rows}
                      />
                    ) : (
                      <Rows name={texts.byHandTab}>{rows(letters, true)}</Rows>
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
                    say(texts.noted(letter.company));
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

/** With a mailbox, Unlisted sends some of them, unless somebody was faster. */
function WhoCanSend(props: {
  readonly letters: readonly WaitingLetterAnswer[];
  /** The mailbox is connected, and nothing goes from it yet. */
  readonly hasToPass: boolean;
  readonly rows: (letters: readonly WaitingLetterAnswer[]) => ReactNode;
}): ReactElement {
  const { letters, hasToPass, rows } = props;
  const cannot = letters.filter(({ byHandOnly }) => byHandOnly);
  const can = letters.filter(({ byHandOnly }) => !byHandOnly);
  return (
    <>
      {cannot.length === 0 ? null : (
        <RowGroup title={texts.cannotSend} hint={texts.cannotSendHint} count={cannot.length}>
          {rows(cannot)}
        </RowGroup>
      )}
      {can.length === 0 ? null : (
        <RowGroup title={texts.canSend} hint={texts.canSendHint(hasToPass)} count={can.length}>
          {rows(can)}
        </RowGroup>
      )}
    </>
  );
}
