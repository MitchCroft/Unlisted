import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ROUTES, type StartCheckAnswer, type StartCheckPoint } from '@unlisted/core';
import { texts as doorTexts } from '../auth/texts.js';
import { useAccount } from '../navigation/account.js';
import { UnknownPage } from '../pages/unknown-page.js';
import { useAnswer, useSaving, type Again } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import {
  AppLink,
  Button,
  Buttons,
  Checks,
  DoorFrame,
  DoorSteps,
  Outcome,
  PageTitle,
  Problem,
  Section,
  WithCode,
} from '../ui/index.js';
import { texts } from './start-check-texts.js';

/** The last step of the first start: whether the settings are right. Only an admin can see it. */
export function StartCheck(): ReactElement {
  const { role, signedInWith } = useAccount().who;
  const isAdmin = role === 'admin';
  // The server refuses everybody else as well.
  const loaded = useAnswer(
    ROUTES.startCheck,
    isAdmin ? { query: { openedAt: window.location.origin } } : undefined,
  );
  if (!isAdmin) return <UnknownPage />;
  const { firstStart, steps } = doorTexts;
  const answer = loaded.state === 'there' ? loaded.answer : undefined;
  const [title, lead] = answer === undefined ? [texts.tab, texts.looking] : saysOf(answer);
  return (
    <DoorFrame
      // Whoever came through the sign-in service has entered no code.
      aside={
        signedInWith === 'local' ? (
          <DoorSteps name={firstStart} steps={steps} current={steps.length - 1} />
        ) : undefined
      }
    >
      <PageTitle lead={loaded.state === 'failed' ? undefined : lead}>{title}</PageTitle>
      <WhenLoaded from={loaded} what={texts.what}>
        {(found) =>
          loaded.state === 'there' ? <Found found={found} again={loaded.again} /> : null
        }
      </WhenLoaded>
      {loaded.state === 'there' ? null : (
        <Buttons>
          <GoOn look="plain" />
        </Buttons>
      )}
    </DoorFrame>
  );
}

/** The way on, which is there whatever the check says, and also without an answer. */
function GoOn({ look }: { readonly look: 'main' | 'plain' }): ReactElement {
  const { people, unreadable } = useAccount();
  return (
    <AppLink href="/" className={`ui-button ui-button-big ui-button-${look}`}>
      {people.length + unreadable.length === 0 ? texts.setUp : texts.toRequests}
    </AppLink>
  );
}

const count = ({ points }: StartCheckAnswer, state: StartCheckPoint['state']): number =>
  points.filter((point) => point.state === state).length;

function saysOf(answer: StartCheckAnswer): readonly [title: string, lead: string] {
  const [wrong, weaker] = [count(answer, 'wrong'), count(answer, 'weaker')];
  if (wrong > 0) return [texts.wrong(wrong), texts.wrongText(wrong)];
  if (count(answer, 'not-known') > 0) return [texts.notKnown, texts.notKnownText];
  if (weaker > 0) return [texts.weaker, texts.weakerText(weaker)];
  return [texts.ready, texts.readyText];
}

function Found(props: { readonly found: StartCheckAnswer; readonly again: Again }): ReactElement {
  const { found, again } = props;
  const { saving, failure, save } = useSaving();
  const [looked, setLooked] = useState(false);
  const wasLooking = useRef(false);
  // The button is off while it works, and loses the focus. The title says what has come of it.
  useEffect(() => {
    if (wasLooking.current && !saving) document.querySelector<HTMLElement>('main h1')?.focus();
    wasLooking.current = saving;
  }, [saving]);

  const isOpen = count(found, 'wrong') + count(found, 'not-known') > 0;
  const isAllRight = !isOpen && count(found, 'weaker') === 0;
  const look = () => {
    setLooked(false);
    save(async () => {
      const failed = await again();
      setLooked(failed === undefined);
      return failed;
    });
  };
  const goOn = <GoOn look={isOpen ? 'plain' : 'main'} />;
  const lookAgain = (
    <Button look={isOpen ? 'main' : 'plain'} size="big" onClick={look} disabled={saving}>
      {saving ? texts.lookingAgain : texts.lookAgain}
    </Button>
  );
  return (
    <>
      {failure === undefined ? null : (
        <Problem failure={failure} title={texts.notAgain}>
          {texts.notAgainText}
        </Problem>
      )}
      <Checks
        name={texts.tab}
        checks={found.points
          // On nearly every system there is nothing to say about these two.
          .filter(({ what, state }) => !['limits', 'tool'].includes(what) || state !== 'right')
          .map((point) => {
            const { what } = point;
            if (point.state === 'right') {
              return {
                id: what,
                isRight: true,
                title: texts.nameOf[what],
                text: rightOf(what, found),
              };
            }
            if (point.state === 'not-known') {
              return {
                ...{ id: what, isRight: false, text: texts.notLookedAtText },
                title: <WithCode sentence={texts.notLookedAt(what)} code={point.code} />,
              };
            }
            const { problem } = point;
            return {
              ...{ id: what, isRight: false, text: problem.detail },
              title: <WithCode sentence={problem.sentence} code={problem.code} />,
            };
          })}
      />
      {isAllRight ? null : <p className="ui-below">{texts.more}</p>}
      <Outcome>{looked ? texts.looked : undefined}</Outcome>
      {isOpen ? (
        <Buttons>
          {lookAgain}
          {goOn}
        </Buttons>
      ) : (
        <Section title={texts.whatNow}>
          <Buttons>
            {goOn}
            {isAllRight ? null : lookAgain}
          </Buttons>
        </Section>
      )}
    </>
  );
}

function rightOf(what: StartCheckPoint['what'], found: StartCheckAnswer): string {
  switch (what) {
    case 'address':
      return texts.address(found.address);
    case 'service':
      return texts.service;
    case 'data':
      return texts.data;
    case 'key':
      return found.hasMailboxes ? texts.keyOpens : texts.keyIsSet;
    case 'limits':
    case 'tool':
      return '';
  }
}
