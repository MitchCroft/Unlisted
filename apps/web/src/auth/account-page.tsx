import type { ReactElement } from 'react';
import { useAccount } from '../navigation/account.js';
import { AppLink, DoorFrame, PageTitle } from '../ui/index.js';
import { OwnPassword } from './own-password.js';
import { OwnService } from './own-service.js';
import { SignOut } from './sign-out.js';
import { texts } from './texts.js';

/** Who is signed in, and the way out. It is about no person, so it has no menu of one. */
export function AccountPage(): ReactElement {
  const { displayName, email, canChangePassword } = useAccount().who;
  return (
    <DoorFrame>
      <PageTitle lead={texts.signedInAs(displayName, email)}>{texts.account}</PageTitle>
      <OwnService />
      {canChangePassword ? <OwnPassword /> : null}
      <SignOut />
      <AppLink href="/">{texts.toStart}</AppLink>
    </DoorFrame>
  );
}
