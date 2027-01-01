import type { ReactElement } from 'react';
import { ROUTES, type ReplyLine } from '@unlisted/core';
import { useAnswer } from '../server/use-server.js';
import { WhenLoaded } from '../server/when-loaded.js';
import { Facts, PlainText, SmallText } from '../ui/index.js';
import { domainsIn } from '../replies/links.js';
import { hasText, whyNoText } from './events.js';
import { texts } from './texts.js';

/** A mail with many links is mostly an advertisement, and the first ones say enough. */
const MOST_DOMAINS = 10;

/**
 * What a company wrote. A stranger decided what is in it, so every part of it is plain text, and no link in
 * it can be pressed.
 */
export function ReplyWords(props: {
  readonly personId: string;
  readonly reply: ReplyLine;
  /** Without who wrote it and about what, where the page says that already. */
  readonly onlyWords?: boolean;
}): ReactElement {
  const { personId, reply, onlyWords = false } = props;
  const loaded = useAnswer(
    ROUTES.reply,
    hasText(reply) ? { params: { personId, replyId: reply.id } } : undefined,
  );
  if (!hasText(reply)) return <p>{whyNoText(reply)}</p>;
  return (
    <WhenLoaded from={loaded} what={texts.reply}>
      {({ content }) =>
        content === undefined ? (
          <p>{texts.noTextHere}</p>
        ) : (
          <>
            {onlyWords ? null : (
              <Facts
                facts={[
                  { name: texts.from, value: content.sender },
                  { name: texts.subject, value: content.subject },
                ]}
              />
            )}
            <PlainText text={content.text} />
            <Hints text={content.text} />
            {content.isCut ? <SmallText>{texts.isCut}</SmallText> : null}
            {content.hasAttachments ? <SmallText>{texts.attachment}</SmallText> : null}
          </>
        )
      }
    </WhenLoaded>
  );
}

/** What the text does not show by itself. Each is quiet, because it is true of every mail. */
function Hints({ text }: { readonly text: string }): ReactElement {
  const domains = domainsIn(text);
  const more = domains.length - MOST_DOMAINS;
  return (
    <>
      {domains.length === 0 ? null : (
        <SmallText>
          {texts.linksLeadTo(domains.slice(0, MOST_DOMAINS).join(', '), Math.max(0, more))}
        </SmallText>
      )}
      <SmallText>{texts.notChecked}</SmallText>
    </>
  );
}
