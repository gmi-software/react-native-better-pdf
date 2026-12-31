// The Demo tab and the scenes of ShowcaseScreen: a reader around a bundled
// document that plays one feature through the public API on load
// (`showcase?feature=<name>`). Screen recordings are made from the scenes.

import { expect, test } from '../support/fixtures';
import { launchWithLink, LOAD_TIMEOUT, openTab } from '../support/viewer';

test('the Demo tab opens the reader, and closing it returns to the tab', async ({
  app,
  screen,
}) => {
  await app.open();
  await openTab(screen, 'Demo');
  await screen.getByTestId('demo-reader').tap();
  await expect(screen.getByTestId('showcase-page')).toHaveText('1 / 6', {
    timeout: LOAD_TIMEOUT,
  });
  await screen.getByTestId('showcase-close').tap();
  await expect(screen.getByTestId('demo-reader')).toBeVisible();
});

test('the search scene searches for its query and counts the matches', async ({
  app,
  device,
  screen,
}) => {
  await launchWithLink({ app, device }, 'showcase?feature=search');
  await expect(screen.getByTestId('showcase-matches')).toHaveText(
    /^\d+ of \d+$/,
    { timeout: LOAD_TIMEOUT },
  );
});

test('the forms scene fills every field it counts', async ({
  app,
  device,
  screen,
}) => {
  await launchWithLink({ app, device }, 'showcase?feature=forms');
  await expect(screen.getByTestId('showcase-fields')).toHaveText(
    /^([1-9]\d*) of \1 fields filled$/,
    { timeout: LOAD_TIMEOUT },
  );
});
