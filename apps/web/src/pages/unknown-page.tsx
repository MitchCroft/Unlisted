import type { ReactElement } from 'react';
import { AppLink, Buttons, DoorFrame, PageTitle } from '../ui/index.js';
import { texts } from './texts.js';

/** For an address that no screen has. It does not repeat the address, which can come from anybody. */
export function UnknownPage(): ReactElement {
  return (
    <DoorFrame>
      <PageTitle lead={texts.unknownLead}>{texts.unknownTitle}</PageTitle>
      <Buttons>
        <AppLink href="/">{texts.toStart}</AppLink>
      </Buttons>
    </DoorFrame>
  );
}
