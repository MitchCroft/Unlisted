import { useEffect, useRef, type ReactElement } from 'react';
import {
  MAIL_FIELD_NAMES,
  MAIL_PRESETS,
  presetForAddress,
  type MailSecurity,
} from '@unlisted/core';
import {
  AppLink,
  Button,
  Buttons,
  Details,
  FieldPair,
  Note,
  Numbered,
  SelectField,
  SmallText,
  TextField,
} from '../../ui/index.js';
import { isSameAddress, mayChooseReadingSecurity } from './servers.js';
import { texts } from './texts.js';
import type { MailboxPart } from './use-mailbox.js';

/** Which mailbox, and what opens it. Sending the form saves both and starts the test. */
export function ConnectForm(props: {
  readonly part: MailboxPart;
  readonly microsoftText: string;
}): ReactElement {
  const { part, microsoftText } = props;
  const { typed, errors, change, refusals, address, busy } = part;
  const preset = MAIL_PRESETS.find(({ id }) => id === typed.provider);
  const appPassword = preset?.status === 'supported' ? preset.appPassword : undefined;
  const isFilledIn = preset?.status === 'supported' && preset.servers !== undefined;
  // For an address of this very provider there is no question what to sign in with.
  const isKnown =
    isFilledIn &&
    preset.domains.length > 0 &&
    presetForAddress(address) === preset &&
    preset.domains.some((domain) => address.toLowerCase().endsWith(`@${domain}`)) &&
    isSameAddress(typed.username, address);

  // Whoever cannot see the page would not know which field is wrong, or that one is.
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (refusals === 0) return;
    const wrong = form.current?.querySelector<HTMLElement>('[aria-invalid]');
    const closed = wrong?.closest('details');
    if (closed) closed.open = true;
    wrong?.focus();
  }, [refusals]);

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        part.save();
      }}
    >
      <SelectField
        label={texts.provider}
        hint={texts.providerHint}
        value={typed.provider}
        options={MAIL_PRESETS.map(({ id, name }) => ({
          value: id,
          label: texts.providers[id] ?? name,
        }))}
        onChange={(provider) => {
          change({ provider });
        }}
      />
      {preset?.status === 'unsupported' ? (
        <Note kind="warning" title={texts.microsoft}>
          {microsoftText}
        </Note>
      ) : (
        <>
          {appPassword === undefined ? null : (
            <>
              <p>{texts.gmailSteps}</p>
              <Numbered
                steps={appPassword.steps.map((step, at) =>
                  at === appPassword.stepWithLink ? (
                    <>
                      {step}{' '}
                      <AppLink href={appPassword.link} outside>
                        {texts.openPage}
                      </AppLink>
                    </>
                  ) : (
                    step
                  ),
                )}
              />
            </>
          )}
          {isFilledIn ? null : (
            <FieldPair>
              <TextField
                label={MAIL_FIELD_NAMES['sending.host']}
                hint={texts.serverHint}
                placeholder={texts.serverExample}
                value={typed.sendingHost}
                error={errors['sending.host']}
                exact
                onChange={(sendingHost) => {
                  change({ sendingHost });
                }}
              />
              <TextField
                label={MAIL_FIELD_NAMES['reading.host']}
                hint={texts.serverHint}
                placeholder={texts.serverExample}
                value={typed.readingHost}
                error={errors['reading.host']}
                exact
                onChange={part.changeReadingHost}
              />
            </FieldPair>
          )}
          {isKnown ? null : (
            <TextField
              label={MAIL_FIELD_NAMES.username}
              hint={texts.usernameHint}
              value={typed.username}
              error={errors.username}
              exact
              onChange={(username) => {
                change({ username });
              }}
            />
          )}
          <TextField
            label={appPassword === undefined ? texts.password : texts.appPassword}
            hint={appPassword === undefined ? texts.passwordHint : texts.appPasswordHint}
            {...(part.passwordGone ? { below: texts.passwordGone } : {})}
            type="password"
            autoComplete="new-password"
            exact
            value={typed.password}
            error={errors.password}
            onChange={(password) => {
              change({ password });
            }}
          />
          {isFilledIn ? null : <Ports part={part} />}
          <Buttons>
            {/* It stays on while it saves, so that the keys do not lose their place. */}
            <Button type="submit">{busy === 'saving' ? texts.starting : texts.test}</Button>
            {part.canKeep ? <Button onClick={part.keep}>{texts.keepOld}</Button> : null}
          </Buttons>
          <SmallText>{texts.testHint}</SmallText>
        </>
      )}
    </form>
  );
}

/** What most people never need, because the usual ones are there already. */
function Ports({ part }: { readonly part: MailboxPart }): ReactElement {
  const { typed, errors, change } = part;
  const securities: readonly { readonly value: MailSecurity; readonly label: string }[] = [
    { value: 'ssl', label: texts.ssl },
    { value: 'starttls', label: texts.starttls },
  ];
  const securityOf = (value: string): MailSecurity => (value === 'starttls' ? value : 'ssl');
  return (
    <Details summary={texts.ports} boxed>
      <FieldPair>
        <TextField
          label={MAIL_FIELD_NAMES['sending.port']}
          hint={texts.portHint.sending}
          value={typed.sendingPort}
          error={errors['sending.port']}
          exact
          onChange={(sendingPort) => {
            change({ sendingPort });
          }}
        />
        <SelectField
          label={MAIL_FIELD_NAMES['sending.security']}
          hint={texts.securityHint}
          value={typed.sendingSecurity}
          error={errors['sending.security']}
          options={securities}
          onChange={(value) => {
            part.changeSecurity('sending', securityOf(value));
          }}
        />
      </FieldPair>
      <FieldPair>
        <TextField
          label={MAIL_FIELD_NAMES['reading.port']}
          hint={texts.portHint.reading}
          value={typed.readingPort}
          error={errors['reading.port']}
          exact
          onChange={(readingPort) => {
            change({ readingPort });
          }}
        />
        {mayChooseReadingSecurity(typed) ? (
          <SelectField
            label={MAIL_FIELD_NAMES['reading.security']}
            hint={texts.securityHint}
            value={typed.readingSecurity}
            error={errors['reading.security']}
            options={securities}
            onChange={(value) => {
              part.changeSecurity('reading', securityOf(value));
            }}
          />
        ) : null}
      </FieldPair>
    </Details>
  );
}
