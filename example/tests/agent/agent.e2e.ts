// The only tests that call a model. Each agent step is paired with a check
// that does not depend on the model, and the visual judgments are ones no
// locator can make (is the text on screen readable, does the page look
// right). Without AI_GATEWAY_API_KEY they are skipped; a recorded step
// replays from the cache without a model call (see E2E.md).

import { expect, test } from '../support/fixtures';
import {
  button,
  errorCode,
  expectPage,
  LOAD_TIMEOUT,
  openEntry,
} from '../support/viewer';

const skip =
  process.env.AI_GATEWAY_API_KEY === undefined ||
  process.env.AI_GATEWAY_API_KEY === ''
    ? 'set AI_GATEWAY_API_KEY to run the agent tests'
    : false;

test(
  'the agent opens a document from the list and it is displayed',
  { skip, tags: ['agent'] },
  async ({ agent, app, screen }) => {
    await app.open();
    await agent.act('open the document titled "Bundled sample" from the list');
    await expectPage(screen, 1, 3, LOAD_TIMEOUT);
    await agent.assert(
      'a PDF page with a "Page 1" heading and paragraphs of text is displayed',
      { vision: true },
    );
  },
);

test(
  'zoomed-in text stays sharp and readable',
  { skip, tags: ['agent'] },
  async ({ agent, app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await button(screen, '2.5×').tap();
    await expect(screen.getByTestId('viewport-status')).toContainText('2.50x');
    await agent.assert(
      'the document text is large, sharp and readable, not blurry or pixelated',
      { vision: true },
    );
  },
);

test(
  'the last page of a long document shows its content',
  { skip, tags: ['agent'] },
  async ({ agent, app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await agent.act('go to the last page of the document');
    await expectPage(screen, 100, 100);
    await agent.assert('the page shows text and a photo, not a blank page', {
      vision: true,
    });
  },
);

test(
  'an invalid document shows an error, not a crash or a blank screen',
  { skip, tags: ['agent'] },
  async ({ agent, app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-malformed-not-a-pdf');
    await expect(errorCode(screen)).toHaveText('invalid-pdf', {
      timeout: LOAD_TIMEOUT,
    });
    await agent.assert(
      'the app shows an error explaining the document could not be opened',
    );
  },
);
