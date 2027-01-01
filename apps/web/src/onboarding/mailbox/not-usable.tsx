import type { ReactElement } from 'react';
import { useAccount } from '../../navigation/account.js';
import { SERVERS } from '../../navigation/places.js';
import { texts as menuTexts } from '../../navigation/texts.js';
import { AppLink } from '../../ui/index.js';
import { texts } from './texts.js';

/**
 * What to do about a mail server that cannot be used. Whoever is the admin gets the way to the page where they
 * can allow it. Nobody is told why it cannot be used: that would say what is in a network.
 */
export function NotUsable(): ReactElement {
  const { who } = useAccount();
  if (who.role !== 'admin') return <>{texts.notUsable.askAdmin}</>;
  return (
    <>
      {texts.notUsable.allow} <AppLink href={SERVERS}>{menuTexts.servers}</AppLink>.
    </>
  );
}
