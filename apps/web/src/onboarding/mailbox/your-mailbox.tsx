import { useEffect, useRef, type ReactElement } from 'react';
import {
  MAIL_FIELD_NAMES,
  type KeptFor,
  type MailSettings,
  type PersonAnswer,
  type ReplyTexts,
} from '@unlisted/core';
import {
  Button,
  Buttons,
  Choices,
  Facts,
  Note,
  Outcome,
  Problem,
  SmallText,
  StepPart,
} from '../../ui/index.js';
import { WhenLoaded } from '../../server/when-loaded.js';
import { ReplyTextsChoice } from '../../replies/reply-texts.js';
import { TextsKeptFor } from '../../replies/texts-kept-for.js';
import { ConnectForm } from './connect-form.js';
import { NotUsable } from './not-usable.js';
import { mailboxTexts, texts } from './texts.js';
import { isWithMicrosoft, type MailboxPart } from './use-mailbox.js';
import { WhatCame } from './what-came.js';

/** How the letters go: from a mailbox that is connected and tested here, or by hand. */
export function YourMailbox(props: {
  readonly id: string;
  readonly number: number;
  readonly part: MailboxPart;
  readonly forOther: boolean;
  /** The details are saved, so there is an address to connect. */
  readonly isThere: boolean;
  /** The set-up is over, so a helper has nothing to choose here any more. */
  readonly isFinished: boolean;
  /** Undefined for somebody who is not saved yet. */
  readonly person: PersonAnswer | undefined;
  readonly onTextsSaved: (replyTexts: ReplyTexts) => void;
  readonly onKeptForSaved: (keptFor: KeptFor) => void;
}): ReactElement {
  const { id, number, part, forOther, isThere } = props;
  const words = forOther ? mailboxTexts.them : mailboxTexts.you;
  const { mailbox, how, mayChange, no, failure, busy } = part;
  /** Only to end the set-up: for anything else, the owner chooses. */
  const isFixed = !mayChange && props.isFinished;
  const inside = useRef<HTMLDivElement>(null);
  const wasInside = useRef(false);

  // The button that was pressed can be gone when the answer comes, and the keys go on from here.
  useEffect(() => {
    if (busy !== undefined || document.activeElement !== document.body) return;
    if (wasInside.current) inside.current?.focus();
    wasInside.current = false;
  }, [busy, mailbox, part.isOpen]);

  return (
    <StepPart id={id} number={number} title={words.title} lead={words.lead}>
      {!isThere ? (
        <Note>{texts.saveFirst}</Note>
      ) : (
        <div
          ref={inside}
          tabIndex={-1}
          onFocus={() => {
            wasInside.current = true;
          }}
          onBlur={({ relatedTarget }) => {
            // Without another place that has them, what had the keys went away.
            wasInside.current = relatedTarget === null;
          }}
        >
          <Choices
            question={texts.how}
            value={how}
            options={[
              { value: 'mailbox', label: words.connect, disabled: isFixed && how !== 'mailbox' },
              {
                value: 'by-hand',
                label: words.byHand,
                small: words.byHandSmall,
                disabled: isFixed && how !== 'by-hand',
              },
            ]}
            onChange={part.choose}
          />
          <WhenLoaded from={part.loaded} what={texts.theMailbox}>
            {() =>
              mailbox === undefined ? null : how === 'by-hand' ? (
                <ByHand
                  part={part}
                  isConnected={mailbox.state !== 'none'}
                  isChosen={mailbox.sendsByHand === true}
                />
              ) : (
                <>
                  <Outcome>{part.wasChosen ? <p>{texts.byHandOver}</p> : null}</Outcome>
                  {mayChange ? null : <Note>{texts.onlyOwner}</Note>}
                  {mailbox.state === 'none' ? (
                    mayChange ? null : (
                      <p>{texts.helperNone}</p>
                    )
                  ) : (
                    <>
                      {mailbox.settings === undefined || (part.isOpen && mayChange) ? null : (
                        <Saved settings={mailbox.settings} />
                      )}
                      <WhatCame part={part} mailbox={mailbox} />
                    </>
                  )}
                  {!mayChange ? null : isWithMicrosoft(part.address) && mailbox.state === 'none' ? (
                    <Note kind="warning" title={texts.microsoft}>
                      {words.microsoftText}
                    </Note>
                  ) : part.isOpen ? (
                    <ConnectForm part={part} microsoftText={words.microsoftText} />
                  ) : null}
                </>
              )
            }
          </WhenLoaded>
          {no === undefined ? null : (
            <Note
              kind="error"
              title={
                no.what === 'wait'
                  ? texts.tooMany
                  : no.what === 'microsoft'
                    ? texts.microsoft
                    : texts.notSaved
              }
            >
              {no.what === 'wait' ? (
                texts.wait(no.time)
              ) : no.what === 'microsoft' ? (
                words.microsoftText
              ) : no.what === 'unreadable' ? (
                texts.unreadable
              ) : no.what === 'server' ? (
                <NotUsable />
              ) : (
                no.message
              )}
            </Note>
          )}
          {failure === undefined ? null : (
            <Problem failure={failure.failure} title={failure.title} />
          )}
          {props.person === undefined || mailbox === undefined ? null : (
            <ReplyTextsChoice
              person={props.person}
              isByHand={how === 'by-hand' && mailbox.state === 'none'}
              onSaved={props.onTextsSaved}
            />
          )}
          {props.isFinished && mailbox !== undefined && keepsTexts(props.person) ? (
            <TextsKeptFor person={props.person} onSaved={props.onKeptForSaved} />
          ) : null}
        </div>
      )}
    </StepPart>
  );
}

/** With "nothing" there is no text that could be kept for some time. */
const keepsTexts = (person: PersonAnswer | undefined): person is PersonAnswer =>
  person !== undefined && person.replyTexts !== 'nothing';

function Saved({ settings }: { readonly settings: MailSettings }): ReactElement {
  const { username, sending, reading } = settings;
  return (
    <Facts
      facts={[
        { name: texts.factUser, value: username },
        {
          name: MAIL_FIELD_NAMES['sending.host'],
          value: texts.factServer(sending.host, sending.port),
        },
        {
          name: MAIL_FIELD_NAMES['reading.host'],
          value: texts.factServer(reading.host, reading.port),
        },
      ]}
    />
  );
}

function ByHand(props: {
  readonly part: MailboxPart;
  readonly isConnected: boolean;
  /** The owner chose it, so it counts from now on. */
  readonly isChosen: boolean;
}): ReactElement {
  const { part, isConnected, isChosen } = props;
  return (
    <>
      {isConnected ? (
        <>
          <SmallText>{texts.stillConnected}</SmallText>
          {part.mayChange ? (
            <Buttons>
              <Button onClick={part.remove}>
                {part.busy === 'removing' ? texts.disconnecting : texts.disconnect}
              </Button>
            </Buttons>
          ) : null}
        </>
      ) : (
        <SmallText>{texts.withoutMailbox}</SmallText>
      )}
      {part.mayChange ? null : isChosen ? (
        <SmallText>{texts.onlyOwnerChooses}</SmallText>
      ) : isConnected ? null : (
        <SmallText>{texts.ownerForGood}</SmallText>
      )}
      <Outcome>
        {part.busy === 'choosing' ? (
          <p>{texts.choosing}</p>
        ) : part.wasRemoved ? (
          <p>{texts.disconnected}</p>
        ) : part.wasChosen ? (
          <p>{texts.byHandSaved}</p>
        ) : null}
      </Outcome>
    </>
  );
}
