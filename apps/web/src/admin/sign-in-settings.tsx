import type { ReactElement } from 'react';
import { ROUTES, type SignInSettingsAnswer } from '@unlisted/core';
import { RefusedSignIns } from '../audit/refused-sign-ins.js';
import { useAccount } from '../navigation/account.js';
import { OwnFrame } from '../navigation/person-frame.js';
import { SIGN_IN, START_CHECK } from '../navigation/places.js';
import { UnknownPage } from '../pages/unknown-page.js';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { AppLink, Card, Columns, Facts, Note, PageTitle, Section, WithCode } from '../ui/index.js';
import { texts } from './sign-in-settings-texts.js';

type Service = NonNullable<SignInSettingsAnswer['service']>;

/** What whoever runs the app has set about signing in. Nobody can change it in the app. */
export function SignInSettings(): ReactElement {
  const isAdmin = useAccount().who.role === 'admin';
  // The server refuses everybody else as well.
  const loaded = useAnswer(ROUTES.signInSettings, isAdmin ? {} : undefined);
  if (!isAdmin) return <UnknownPage />;
  return (
    <OwnFrame current={SIGN_IN}>
      <Columns
        list={
          <WhenLoaded from={loaded} what={texts.what}>
            {({ service, takesPasswords }) => (
              <>
                <PageTitle lead={texts.lead}>{texts.title}</PageTitle>
                {service === undefined ? (
                  <Section title={texts.whoGetsIn}>
                    <Card look="soft">{texts.onlyPasswords}</Card>
                  </Section>
                ) : (
                  <WithService service={service} takesPasswords={takesPasswords} />
                )}
                <RefusedSignIns />
              </>
            )}
          </WhenLoaded>
        }
      />
    </OwnFrame>
  );
}

function WithService(props: {
  readonly service: Service;
  readonly takesPasswords: boolean;
}): ReactElement {
  const { service, takesPasswords } = props;
  const name = texts.theService(service.name);
  const { adminGroup, userGroup, allowedDomains, makesAccounts, accountsOfOthers } = service;
  return (
    <>
      {accountsOfOthers === 0 ? null : (
        <Note
          kind="warning"
          isQuiet
          title={<WithCode sentence={texts.ofOthers(accountsOfOthers)} code="START-37" />}
        >
          <p>{texts.ofOthersText(accountsOfOthers, name, takesPasswords)}</p>
        </Note>
      )}
      <Section title={texts.whoGetsIn}>
        <Card look="soft">
          {takesPasswords ? '' : texts.alone(name)}
          {whoGetsIn(service, name)}
        </Card>
        <Facts
          facts={[
            { name: texts.passwords, value: takesPasswords ? texts.on : texts.off },
            { name: texts.adminGroup, value: adminGroup ?? texts.noGroup },
            { name: texts.userGroup, value: userGroup ?? texts.everybodyMay(name) },
            { name: texts.newAccounts, value: makesAccounts ? texts.automatic : texts.notMade },
            ...(makesAccounts
              ? [{ name: texts.emailDomains, value: allowedDomains?.join(', ') ?? texts.anyDomain }]
              : []),
          ]}
        />
        {adminGroup === undefined && userGroup === undefined ? null : (
          <p className="ui-below">
            {texts.groupsWhen(service.askAgainMinutes)}{' '}
            {takesPasswords ? texts.groupsNotFor(name) : null}
          </p>
        )}
        <p className="ui-below">{texts.connecting(name)}</p>
      </Section>
      <Section title={texts.whoIsAdmin}>
        <p>
          {adminGroup === undefined
            ? texts.nobodyIsAdmin(name)
            : texts.groupDecides(adminGroup, name)}{' '}
          {takesPasswords ? texts.passwordsKeep : null}
        </p>
      </Section>
      <Section title={texts.service}>
        <Facts
          facts={[
            { name: texts.name, value: service.name ?? texts.noName },
            { name: texts.address, value: service.address },
            { name: texts.clientId, value: service.clientId },
            { name: texts.secret, value: texts.secretIsSet },
            {
              name: texts.returnAddress,
              hint: texts.returnAddressHint,
              value: service.returnAddress,
            },
            {
              name: texts.signedOutAddress,
              hint: texts.signedOutAddressHint,
              value: service.signedOutAddress,
            },
            { name: texts.scopes, value: service.scopes.join(', ') },
            { name: texts.fields, value: texts.fieldsAre(service.fields) },
            ...(service.allowsHttp
              ? [
                  {
                    name: texts.http,
                    value: <WithCode sentence={texts.httpText} code="START-35" />,
                  },
                ]
              : []),
            ...(service.allowsPrivateAddress
              ? [{ name: texts.privateAddress, value: texts.privateAddressText }]
              : []),
          ]}
        />
        <p className="ui-below">
          <AppLink href={START_CHECK}>{texts.seeWhether}</AppLink>
        </p>
      </Section>
      <Section title={texts.ifNot(name)}>
        <p>{texts.ifNotText(takesPasswords)}</p>
      </Section>
    </>
  );
}

/** What the settings mean together, in one sentence. */
function whoGetsIn(service: Service, name: string): string {
  const { adminGroup, userGroup, allowedDomains, makesAccounts } = service;
  if (!makesAccounts) return texts.nobody(name);
  if (userGroup !== undefined) {
    const groups = [adminGroup, userGroup].filter((group) => group !== undefined);
    return texts.groups(groups, name, allowedDomains);
  }
  if (allowedDomains !== undefined) return texts.domains(name, allowedDomains);
  return texts.everybody(name);
}
