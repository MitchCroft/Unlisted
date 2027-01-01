import { useState, type ReactElement, type ReactNode } from 'react';
import {
  ROUTES,
  type FormAnswer,
  type FormProblem,
  type PersonLine,
  type RequestAnswer,
} from '@unlisted/core';
import { OldDetailsNote } from '../letters/old-details.js';
import { Refused } from '../letters/refused.js';
import { useIsOwn } from '../navigation/account.js';
import { useWork, type Came } from '../replies/use-work.js';
import { useLookAgain } from '../server/use-look-again.js';
import { useSaving, useServer, type Again } from '../server/use-server.js';
import {
  AppLink,
  Button,
  Buttons,
  Card,
  Icon,
  Note,
  Section,
  SmallText,
  Steps,
  ToCopy,
} from '../ui/index.js';
import { texts } from './texts.js';

type Said = 'submitted' | FormProblem;

/**
 * The form that a company wants to have filled in. Unlisted opens it never by itself, and gives its page
 * nothing: whoever fills it in copies what it asks for.
 */
export function FormCard(props: {
  readonly person: PersonLine;
  readonly request: RequestAnswer;
  /** Asks for the request once more. */
  readonly again: Again;
  /** What the page shows of the request is older than what the server has. */
  readonly onChanged: (says?: string) => void;
}): ReactElement {
  const { person, request, again, onChanged } = props;
  const { form, formOnHold } = request;
  const isOwn = useIsOwn(person.id);
  const server = useServer();
  const work = useWork(person.id);
  const { save, saving } = useSaving();
  const [now, setNow] = useState<Said>();
  /** With what was here then. */
  const [came, setCame] = useState<{ readonly end: Came; readonly about: string }>();
  // A form on hold can have the same fingerprint as before.
  const about = form === undefined ? `on hold ${formOnHold ?? ''}` : form.fingerprint;
  // If only the answer got lost, this page shows what became of it as soon as the server knows.
  if (came?.end.kind === 'lost' && came.about !== about) setCame(undefined);
  useLookAgain(came?.end.kind === 'lost', again);

  const say = (said: Said, fingerprint: string) => {
    save(async () => {
      setNow(said);
      setCame(undefined);
      const params = { personId: person.id, ref: request.ref };
      const end = await work(
        said === 'submitted'
          ? server.send(ROUTES.sayFormSubmitted, { params, body: { fingerprint } })
          : server.send(ROUTES.reportForm, { params, body: { problem: said, fingerprint } }),
      );
      if (end.kind === 'ended' && end.run.state === 'done' && end.run.needs === undefined) {
        onChanged(said === 'submitted' ? texts.formNoted : texts.formSaid);
        return undefined;
      }
      setCame({ end, about });
      onChanged();
      return undefined;
    });
  };
  const button = (said: Said, fingerprint: string, label: string, look: 'main' | 'plain') => (
    <Button
      look={look}
      onClick={() => {
        say(said, fingerprint);
      }}
    >
      {saving && now === said ? texts.noting : label}
    </Button>
  );
  const problem = came === undefined ? null : <NotNoted came={came.end} />;

  if (form === undefined) {
    return (
      <Card look="soft" title={formOnHold === undefined ? texts.formGone : texts.formHeld}>
        <p>{formOnHold === undefined ? texts.formGoneText : texts.formHeldText}</p>
        {formOnHold === undefined ? null : (
          <Buttons>{button('try-again', formOnHold, texts.tryForm, 'main')}</Buttons>
        )}
        {problem}
      </Card>
    );
  }
  const { fingerprint, canDemandId, toldThem } = form;
  return (
    <Section title={texts.formTitle}>
      <OldDetailsNote oldDetails={form.oldDetails} isOwn={isOwn} advice="form" />
      <Steps
        key={fingerprint}
        steps={[
          { title: texts.formOpenTitle, children: <FormPage page={form.page} /> },
          { title: texts.formCopyTitle, children: <ToEnter form={form} /> },
          {
            title: texts.formSayTitle,
            children: (
              <>
                <p>{texts.formSayText}</p>
                <Buttons>
                  {button('submitted', fingerprint, texts.submitted, 'main')}
                  {canDemandId
                    ? button(
                        'demands-id',
                        fingerprint,
                        isOwn ? texts.asksId : texts.asksIdOther,
                        'plain',
                      )
                    : null}
                  {toldThem.includes('asks-for-more')
                    ? null
                    : button('asks-for-more', fingerprint, texts.asksMore, 'plain')}
                  {toldThem.includes('broken')
                    ? null
                    : button('broken', fingerprint, texts.broken, 'plain')}
                </Buttons>
                {problem}
                {toldThem.map((what) => (
                  <SmallText key={what}>{texts.toldThem[what]}</SmallText>
                ))}
                <SmallText>{canDemandId ? texts.noIdNeeded : texts.idNoted}</SmallText>
              </>
            ),
          },
        ]}
      />
    </Section>
  );
}

/** The way there. A company chose the address, so its domain is in sight before anybody opens it. */
function FormPage({ page }: { readonly page: string }): ReactElement {
  const url = URL.canParse(page) ? new URL(page) : undefined;
  if (url?.protocol !== 'https:') return <p>{texts.formNoPage}</p>;
  return (
    <>
      <p>{texts.formDomain(url.hostname)}</p>
      <Buttons>
        <AppLink outside href={page} className="ui-button">
          <Icon name="outside" />
          {texts.openForm}
        </AppLink>
      </Buttons>
      <SmallText>{page}</SmallText>
    </>
  );
}

function ToEnter({ form }: { readonly form: FormAnswer }): ReactElement {
  const { enter, text, asksFor, instructions } = form;
  const pieces = [
    ...enter.map(({ label, value }) => ({ name: label, text: value })),
    ...(text === undefined ? [] : [{ name: texts.yourRequest, text, long: true }]),
  ];
  const say = (words: string | undefined): ReactNode =>
    words === undefined || words.trim() === '' ? null : <p>{words}</p>;
  return (
    <>
      {say(asksFor)}
      {say(instructions)}
      {pieces.length === 0 ? <p>{texts.nothingToCopy}</p> : <ToCopy pieces={pieces} />}
      <p>{texts.leaveOut}</p>
    </>
  );
}

function NotNoted({ came }: { readonly came: Came }): ReactElement {
  if (came.kind === 'refused') return <Refused no={came.no} title={texts.formNotNoted} />;
  if (came.kind === 'ended') {
    return (
      <Note kind="error" title={texts.formNotNoted}>
        <p>{came.run.outcome ?? texts.formNotNotedText}</p>
      </Note>
    );
  }
  return (
    <Note kind="error" title={texts.formNotKnown}>
      <p>{texts.formNotKnownText}</p>
    </Note>
  );
}
