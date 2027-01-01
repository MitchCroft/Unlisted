import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ROUTES, checkShape } from '@unlisted/core';
import { useUnsaved } from '../pages/unsaved.js';
import { Button, Buttons, Question, SmallText, TextArea } from '../ui/index.js';
import { texts } from './texts.js';

const MOST = 100_000;

/** Why the server would not take a text. Undefined if it does. */
function wrongWith(text: string): string | undefined {
  if (text.trim() === '') return texts.pasteFirst;
  if (checkShape(ROUTES.addReply.body, { text }).ok) return undefined;
  return text.length > MOST ? texts.tooLong : texts.notText;
}

/**
 * A field for words that came another way. What is in it stays until this part is gone, so take it away only
 * once they are saved. It is kept nowhere else.
 */
export function PasteForm(props: {
  readonly label: string;
  readonly below: string;
  /** What the button does, and the same while it goes on. */
  readonly save: string;
  readonly saving: string;
  readonly isSaving: boolean;
  /** Called only with a text that the server takes. */
  readonly onSave: (text: string) => void;
  readonly onCancel: () => void;
  /** Why it is not saved, between the field and the buttons. */
  readonly children: ReactNode;
}): ReactElement {
  const { label, below, save, saving, isSaving, onSave, onCancel, children } = props;
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState<string>();
  const [isAsking, setIsAsking] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  const isEmpty = text.trim() === '';
  useUnsaved(!isEmpty);
  // Somebody pressed a button to come here.
  useEffect(() => {
    place.current?.querySelector('textarea')?.focus();
  }, []);
  return (
    <div ref={place}>
      <TextArea
        label={label}
        hint={{ noneBecause: 'what stands around it says it' }}
        below={below}
        rows={8}
        value={text}
        error={wrong}
        disabled={isSaving}
        onChange={(typed) => {
          setText(typed);
          setWrong(undefined);
        }}
      />
      {children}
      <Buttons>
        <Button
          look="main"
          onClick={() => {
            const found = wrongWith(text);
            setWrong(found);
            if (found === undefined) onSave(text);
            else place.current?.querySelector('textarea')?.focus();
          }}
        >
          {isSaving ? saving : save}
        </Button>
        {isSaving ? null : (
          <Button
            onClick={() => {
              if (isEmpty) onCancel();
              else setIsAsking(true);
            }}
          >
            {texts.cancel}
          </Button>
        )}
      </Buttons>
      <SmallText>{texts.keptNowhere}</SmallText>
      {isAsking ? (
        <Question
          title={texts.throwAway}
          yes={texts.yesThrowAway}
          onYes={onCancel}
          onClose={() => {
            setIsAsking(false);
          }}
        >
          <p>{texts.throwAwayText}</p>
        </Question>
      ) : null}
    </div>
  );
}
