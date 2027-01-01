import type { ReactElement } from 'react';
import { ROUTES } from '@unlisted/core';
import { useAccount } from '../navigation/account.js';
import { useAnswer } from '../server/use-server.js';
import { AppLink, DoorFrame, PageTitle, Section } from '../ui/index.js';
import { SignOut } from './sign-out.js';
import { texts } from './texts.js';

/** Who is signed in, and the way out. It is about no person, so it has no menu of one. */
export function AccountPage(): ReactElement {
  const { displayName, email, signedInWith } = useAccount().who;
  return (
    <DoorFrame>
      <PageTitle lead={texts.signedInAs(displayName, email)}>{texts.account}</PageTitle>
      <Section title={texts.howYouSignIn}>
        {signedInWith === 'service' ? <WithService /> : <p>{texts.withPassword}</p>}
      </Section>
      <SignOut />
      <AppLink href="/">{texts.toStart}</AppLink>
    </DoorFrame>
  );
}

/** An account that came through the service has no password here, so there is none to change. */
function WithService(): ReactElement | null {
  const door = useAnswer(ROUTES.door, {});
  if (door.state === 'loading') return null;
  const name = door.state === 'there' ? door.answer.service?.name : undefined;
  return <p>{texts.withService(texts.theService(name))}</p>;
}
