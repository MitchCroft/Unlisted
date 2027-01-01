import type { ReactElement, ReactNode } from 'react';
import type { MailboxAnswer, MailboxTest } from '@unlisted/core';
import { Button, Buttons, Note, Outcome, WithCode } from '../../ui/index.js';
import { NotUsable } from './not-usable.js';
import { isSameAddress, typedFrom } from './servers.js';
import { texts } from './texts.js';
import type { MailboxPart } from './use-mailbox.js';

type Failed = Extract<MailboxTest, { state: 'failed' }>;

/** How the saved mailbox is doing: tested, being tested, or what is wrong with it and what to do. */
export function WhatCame(props: {
  readonly part: MailboxPart;
  readonly mailbox: MailboxAnswer;
}): ReactElement {
  const { part, mailbox } = props;
  const { test, state, settings } = mailbox;
  const { mayChange, isOpen } = part;
  const mayTest = mayChange && state === 'saved' && !isOpen;
  const isPassed = test.state === 'passed' && state === 'saved';
  const isOther =
    settings !== undefined && isPassed && !isSameAddress(settings.username, part.address);
  return (
    <>
      {/* Always there, so that a screen reader reads out what comes into it. */}
      <Outcome>{isPassed ? <p>{texts.passed}</p> : null}</Outcome>
      <div role="status">
        {test.state === 'running' ? <Note>{texts.running}</Note> : null}
        {part.couldNotLook ? <p>{texts.notLooked}</p> : null}
      </div>
      {isOther ? <Note>{texts.otherAddress(part.address, settings.username)}</Note> : null}
      {state === 'reconnect' ? (
        isRefused(test) ? (
          <Note
            kind="error"
            title={<WithCode sentence={texts.refusedTwice} code={test.problemCode} />}
          >
            {texts.refusedTwiceText}
          </Note>
        ) : (
          <Note kind="warning" title={texts.notOpened}>
            {texts.notOpenedText}
          </Note>
        )
      ) : null}
      {state === 'saved' && test.state === 'failed' ? (
        <TestFailed part={part} mailbox={mailbox} test={test} />
      ) : null}
      {state === 'saved' && test.state === 'never' ? (
        <Note kind="warning" title={texts.never}>
          {texts.neverText}
        </Note>
      ) : null}
      {mayTest && test.state !== 'running' ? (
        <Buttons>
          <Button onClick={part.testAgain}>
            {part.busy === 'testing' ? texts.starting : texts.again}
          </Button>
          <Button onClick={part.open}>{texts.change}</Button>
        </Buttons>
      ) : null}
    </>
  );
}

function TestFailed(props: {
  readonly part: MailboxPart;
  readonly mailbox: MailboxAnswer;
  readonly test: Failed;
}): ReactElement {
  const { part, mailbox, test } = props;
  const { mailboxesNotFound = [], about, problem, problemCode } = test;
  const { settings } = mailbox;
  const isGmail = settings !== undefined && typedFrom(settings, '').provider === 'gmail';
  const areFoldersMissing = mailboxesNotFound.length > 0;
  return (
    <Note
      kind="error"
      title={<WithCode sentence={texts.testFailed} code={problemCode} />}
      actions={
        areFoldersMissing && part.mayChange ? (
          <Button onClick={part.readUsualFolders}>{texts.readUsual}</Button>
        ) : undefined
      }
    >
      <p>
        {/* The words for a password and for folders say it without this. */}
        {problem === 'wrong-password' || areFoldersMissing ? null : <>{texts[about]} </>}
        {areFoldersMissing
          ? texts.foldersNotFound(mailboxesNotFound.join(', '))
          : wordsFor(test, isGmail)}
      </p>
    </Note>
  );
}

const isRefused = (test: MailboxTest): test is Failed =>
  test.state === 'failed' && test.problem === 'wrong-password';

function wordsFor({ problem }: Failed, isGmail: boolean): ReactNode {
  switch (problem) {
    case 'wrong-password':
      return isGmail ? texts.wrongAppPassword : texts.wrongPassword;
    case 'server-unreachable':
      return isGmail ? texts.unreachableGmail : texts.unreachable;
    case 'bad-certificate':
      return texts.badCertificate;
    case 'server-not-usable':
      return <NotUsable />;
    case 'sender-refused':
      return texts.senderRefused;
    case 'sender-not-checked':
      return texts.senderNotChecked;
    case 'sending-limit':
    case 'refused-for-now':
      return texts.busyServer;
    case 'address-not-supported':
      return texts.specialAddress;
    case 'disk-full':
      return texts.diskFull;
    case 'addresses-refused':
    case 'busy':
    case 'interrupted':
    case 'letters-changed':
    case 'mailbox-not-read':
    case 'no-consent':
    case 'not-chosen':
    case 'record-put-back':
      return texts.brokeOff;
  }
}
