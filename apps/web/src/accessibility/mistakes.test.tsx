import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { DoorFrame, Frame, OpenPage, PageTitle } from '../ui/index.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import frame from '../ui/frame.css?raw';
import { mistakes } from './mistakes.test-helper.js';
import { quickStyles } from './quick-styles.test-helper.js';

/** Draws something on a page, and takes it away again, because every test is looked at when it ends. */
async function found(what: ReactElement, of?: 'page' | 'part'): Promise<string[]> {
  const { unmount } = render(what);
  const names = (await mistakes(of)).map((one) => one.slice(0, one.indexOf(':')));
  unmount();
  return names;
}

const onPage = (what: ReactElement) => (
  <DoorFrame>
    <PageTitle>Settings</PageTitle>
    {what}
  </DoorFrame>
);

describe('[ui-accessibility] what axe finds on a page', () => {
  it('is nothing on one without a mistake', async () => {
    expect(await found(onPage(<button type="button">Save</button>))).toEqual([]);
  });

  it.each<[string, ReactElement, string]>([
    ['a button without a name', <button type="button" />, 'button-name'],
    ['a field without a label', <input type="text" />, 'label'],
    ['a role that the element cannot have', <h2 role="button">Save</h2>, 'aria-allowed-role'],
    ['a role that does not exist', <div role="buton">Save</div>, 'aria-roles'],
    ['something that points to nowhere', <i role="img" aria-labelledby="no" />, 'role-img-alt'],
    ['a heading that leaves out a level', <h4>Mailbox</h4>, 'heading-order'],
    [
      'a list with something else in it',
      <ul>
        <p>Mailbox</p>
      </ul>,
      'list',
    ],
    [
      'a button whose name is not what it shows',
      <button type="button" aria-label="Keep it">
        Save
      </button>,
      'label-content-name-mismatch',
    ],
    [
      'something to press that nobody hears of',
      <div aria-hidden="true">
        <button type="button">Save</button>
      </div>,
      'aria-hidden-focus',
    ],
    ['a second main area', <main>More</main>, 'landmark-no-duplicate-main'],
  ])('is %s', async (_, planted, rule) => {
    expect(await found(onPage(planted))).toContain(rule);
  });

  it('is a page without a main area and a first heading, but not a part without them', async () => {
    const part = <p>Nothing was sent.</p>;
    expect(await found(part)).toEqual(
      expect.arrayContaining(['landmark-one-main', 'page-has-heading-one', 'region']),
    );
    expect(await found(part, 'part')).toEqual([]);
    expect(await found(<button type="button" />, 'part')).toEqual(['button-name']);
  });

  it('names the element, and says what to do', async () => {
    const { unmount } = render(onPage(<button type="button" className="ui-button" />));
    expect(await mistakes()).toEqual([
      expect.stringMatching(
        /^button-name: Buttons must have .*<button type="button" class="ui-button">.*Fix any of/s,
      ),
    ]);
    unmount();
  });
});

describe('[ui-accessibility] the two menus of a page', () => {
  const withMenus = (
    <OpenPage value={() => undefined}>
      <Frame
        person={{ name: 'Tess Example', role: 'You' }}
        others={[]}
        places={[
          { href: '/', label: 'Overview', icon: 'home', count: '4 to do', badge: '4' },
          {
            href: '/letters',
            label: 'Check and send',
            shortLabel: 'Check',
            icon: 'letter',
            count: '12 letters',
            badge: '12',
          },
        ]}
        foot={[]}
        current="/"
      >
        <PageTitle>Overview</PageTitle>
      </Frame>
    </OpenPage>
  );

  it('are looked at one at a time, the one for a phone too', async () => {
    setNarrow(false);
    const { container, unmount } = render(withMenus);
    const [side, tabs] = container.querySelectorAll('nav');
    const spoil = (menu: Element | undefined) => {
      const link = document.createElement('a');
      link.href = '/';
      menu?.append(link);
      return link;
    };
    expect(await mistakes()).toEqual([]);
    const atTheSide = spoil(side);
    expect(await mistakes()).toEqual([expect.stringContaining('link-name')]);
    setNarrow(true);
    expect(await mistakes()).toEqual([]);
    atTheSide.remove();
    spoil(tabs);
    expect(await mistakes()).toEqual([expect.stringContaining('link-name')]);
    expect(container.querySelector('[hidden]')).toBeNull();
    unmount();
    setNarrow(false);
  });

  it('are shown one at a time by the styles', () => {
    const [wide = '', narrow = ''] = frame.split('@media (max-width: 1080px)');
    expect(wide).toMatch(/\n\.ui-top,\n\.ui-tabs \{\n {2}display: none;/);
    expect(narrow).toMatch(/\n {2}\.ui-side \{\n {4}display: none;/);
  });
});

describe('[ui-accessibility] the faster way to ask for a style', () => {
  const styled = (
    <div>
      {[false, true].map((open) => (
        <div key={String(open)} hidden={!open}>
          <dialog open={open}>
            <b style={{ visibility: open ? 'visible' : 'hidden' }}>
              <input type={open ? 'text' : 'hidden'} />
            </b>
          </dialog>
          <details open={open}>
            <summary>More</summary>
            <p>Text</p>
          </details>
        </div>
      ))}
    </div>
  );
  const styles = (container: Element) =>
    [...container.querySelectorAll('*')].map((element) => {
      const style = window.getComputedStyle(element);
      const names = ['display', 'visibility', 'font-weight'];
      return [style.display, ...names.map((name) => style.getPropertyValue(name))];
    });

  it('gives the same answers, also when it has seen others like it', () => {
    const { container, unmount } = render(styled);
    const slow = styles(container);
    const end = quickStyles();
    expect([styles(container), styles(container)]).toEqual([slow, slow]);
    end();
    expect(new Set(slow.map(([display]) => display)).size).toBeGreaterThan(2);
    unmount();
  });

  it('is left out when the page has styles of its own, which can hide anything', () => {
    const { container, unmount } = render(
      <>
        <style>{'.gone { display: none }'}</style>
        <p>Text</p>
        <p className="gone">Text</p>
      </>,
    );
    const end = quickStyles();
    expect(styles(container).map(([display]) => display)).toEqual(['none', 'block', 'none']);
    end();
    unmount();
  });
});

describe('[ui-accessibility] the end of every test', () => {
  // Passes only if it fails, which it does only because of the look that `test-setup.ts` takes after it.
  it.fails('takes a look at what the test has drawn', () => {
    render(onPage(<button type="button" />));
  });
});
