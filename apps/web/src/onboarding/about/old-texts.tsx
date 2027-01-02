import { useEffect, useState, type ReactElement } from 'react';
import { ROUTES, type PersonAnswer, type RequestLine } from '@unlisted/core';
import { oldDetailsTexts } from '../../letters/old-details-texts.js';
import { pageOf } from '../../navigation/people.js';
import { versionOnPage } from '../../server/based-on.js';
import { useAnswer } from '../../server/use-server.js';
import { useWork, type AwaitedWork } from '../../server/use-work.js';
import { LinkList, Note } from '../../ui/index.js';
import { texts } from './texts.js';

/** So many are named. */
const NAMED = 10;
/** What brings new details to the removal tool, which then says what it did with the letters. */
const HAND_OVER: AwaitedWork = {
  kinds: ['update_profile', 'prepare'],
  eachCounts: false,
  isSure: false,
};

/** Which letters and forms still have details from before, and what did not go because the person moved. */
export function OldTexts(props: {
  readonly person: PersonAnswer;
  readonly forOther: boolean;
}): ReactElement | null {
  const { person, forOther } = props;
  const { id } = person;
  const version = versionOnPage(person);
  const loaded = useAnswer(ROUTES.requests, { params: { personId: id } });
  /** The version whose way to the removal tool is over, one way or another. */
  const [known, setKnown] = useState(version);
  useWork(id, known === version ? undefined : HAND_OVER, async () => {
    if (loaded.state !== 'loading') await loaded.again();
    setKnown(version);
  });
  const again = loaded.state === 'loading' ? undefined : loaded.again;
  const isOnItsWay = known !== version;
  // At once too: until they are there, each text may have those from before.
  useEffect(() => {
    if (isOnItsWay) void again?.();
  }, [again, isOnItsWay]);
  // What is not known here is beside each letter too, so a failure needs no words.
  if (loaded.state !== 'there') return null;
  const { requests } = loaded.answer;
  const old = requests.filter(({ oldDetails }) => oldDetails?.isCertain === true);
  const behind = requests.filter(({ oldDetails }) => oldDetails?.isBehind === true);
  const unsure = requests.filter(
    ({ oldDetails }) => oldDetails?.isCertain === false && oldDetails.isBehind !== true,
  );
  const moved = requests.filter(({ setAsideByMove }) => setAsideByMove !== undefined);
  const { title, unsureTitle } = forOther ? oldDetailsTexts.them : oldDetailsTexts.you;
  return (
    <>
      {old.length === 0 ? null : (
        <Note kind="warning" title={title}>
          <p>{texts.oldTexts}</p>
          <Companies personId={id} requests={old} />
        </Note>
      )}
      {behind.length === 0 ? null : (
        <Note kind="warning" title={texts.behindTitle}>
          <p>{texts.behindTexts(behind.length)}</p>
        </Note>
      )}
      {unsure.length === 0 ? null : (
        <Note title={unsureTitle}>
          <p>{texts.unsureTexts}</p>
          <Companies personId={id} requests={unsure} />
        </Note>
      )}
      {moved.length === 0 ? null : (
        <Note title={texts.movedTitle}>
          <p>{texts.movedText}</p>
          <Companies personId={id} requests={moved} />
        </Note>
      )}
    </>
  );
}

function Companies(props: {
  readonly personId: string;
  readonly requests: readonly RequestLine[];
}): ReactElement {
  const { personId, requests } = props;
  const more = requests.length - NAMED;
  return (
    <>
      <LinkList
        links={requests
          .slice(0, NAMED)
          .map(({ company, ref }) => ({ href: pageOf.open(personId, ref), label: company }))}
      />
      {more > 0 ? <p>{texts.moreCompanies(more)}</p> : null}
    </>
  );
}
