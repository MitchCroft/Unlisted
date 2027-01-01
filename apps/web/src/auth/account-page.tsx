import type { ReactElement } from 'react';
import { useAccount } from '../navigation/account.js';
import { AppLink, DoorFrame, PageTitle } from '../ui/index.js';
import { OwnService } from './own-service.js';
import { SignOut } from './sign-out.js';
import { texts } from './texts.js';

/** Who is signed in, and the way out. It is about no person, so it has no menu of one. */
export function AccountPage(): ReactElement {
  const { displayName, email } = useAccount().who;
  return (
    <DoorFrame>
      <PageTitle lead={texts.signedInAs(displayName, email)}>{texts.account}</PageTitle>
      <OwnService />
      <SignOut />
      <AppLink href="/">{texts.toStart}</AppLink>
    </DoorFrame>
  );
}
