import type { ReactElement } from 'react';
import { ROUTES, type ReplyAnswer, type ReplyLine } from '@unlisted/core';
import { useAnswer, type Loaded } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { Facts, PlainText, SmallText } from '../ui/index.js';
import { domainsIn } from '../replies/links.js';
import { hasText, whyNoText } from './events.js';
import { texts } from './texts.js';

/** A mail with many links is mostly an advertisement, and the first ones say enough. */
const MOST_DOMAINS = 10;

/** Asks for what a reply says, and whether somebody can say what it means, if there is something to ask for. */
export const useWords = (
  personId: string,
  reply: ReplyLine | undefined,
  /** From `canAskWithoutText`. */
  alsoWithoutText = false,
): Loaded<ReplyAnswer> =>
  useAnswer(
    ROUTES.reply,
    reply !== undefined && (hasText(reply) || alsoWithoutText)
      ? { params: { personId, replyId: reply.id } }
      : undefined,
  );

/** Where somebody can read it: here only if the text is there. Undefined while nobody knows yet. */
export function readInOf(
  reply: ReplyLine,
  from: Loaded<ReplyAnswer>,
): 'app' | 'mailbox' | undefined {
  if (!hasText(reply) || from.state === 'failed') return 'mailbox';
  if (from.state === 'loading') return undefined;
  return from.answer.content === undefined ? 'mailbox' : 'app';
}

/** The same as `ShownWords`, and asks for it. */
export function ReplyWords(props: {
  readonly personId: string;
  readonly reply: ReplyLine;
  readonly onlyWords?: boolean;
}): ReactElement {
  const { personId, reply, onlyWords = false } = props;
  return <ShownWords reply={reply} from={useWords(personId, reply)} onlyWords={onlyWords} />;
}

/**
 * What a company wrote. A stranger decided what is in it, so every part of it is plain text, and no link in
 * it can be pressed.
 */
export function ShownWords(props: {
  readonly reply: ReplyLine;
  /** From `useWords`. */
  readonly from: Loaded<ReplyAnswer>;
  /** Without who wrote it and about what, where the page says that already. */
  readonly onlyWords?: boolean;
}): ReactElement {
  const { reply, from, onlyWords = false } = props;
  if (!hasText(reply)) {
    return (
      <>
        <p>{whyNoText(reply)}</p>
        {from.state === 'failed' ? (
          <WhenLoaded from={from} what={texts.reply}>
            {() => null}
          </WhenLoaded>
        ) : null}
      </>
    );
  }
  return (
    <WhenLoaded from={from} what={texts.reply}>
      {({ content, namedOnlyInText = false }) =>
        content === undefined ? (
          <p>{texts.noTextHere}</p>
        ) : (
          <>
            {(onlyWords && !namedOnlyInText) || facts(content).length === 0 ? null : (
              <Facts facts={facts(content)} />
            )}
            {namedOnlyInText ? <SmallText>{texts.onlyInText}</SmallText> : null}
            <PlainText text={content.text} />
            <Hints text={content.text} />
            {reply.text === 'pasted' ? <SmallText>{texts.byHand}</SmallText> : null}
            {content.isCut ? <SmallText>{texts.isCut}</SmallText> : null}
            {content.hasAttachments ? <SmallText>{texts.attachment}</SmallText> : null}
          </>
        )
      }
    </WhenLoaded>
  );
}

/** An answer that somebody added has neither. */
const facts = ({ sender, subject }: { readonly sender: string; readonly subject: string }) =>
  [
    { name: texts.from, value: sender },
    { name: texts.subject, value: subject },
  ].filter(({ value }) => value.trim() !== '');

/** What the text does not show by itself. Each is quiet, because it is true of every mail. */
function Hints({ text }: { readonly text: string }): ReactElement {
  const { domains, hasUncertain } = domainsIn(text);
  const more = domains.length - MOST_DOMAINS;
  return (
    <>
      {domains.length === 0 ? null : (
        <SmallText>
          {texts.linksLeadTo(domains.slice(0, MOST_DOMAINS).join(', '), Math.max(0, more))}
        </SmallText>
      )}
      {hasUncertain ? <SmallText>{texts.linkUncertain(domains.length === 0)}</SmallText> : null}
      <SmallText>{texts.notChecked}</SmallText>
    </>
  );
}
