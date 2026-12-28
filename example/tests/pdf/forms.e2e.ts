// Forms (AcroForm) on the `forms` fixture: filled in by touch and from code
// (ref.setFormFieldValues), read back (ref.getFormFields, listed on the
// event line by "Fields"), with onFormChange for the reader's changes only,
// exported (ref.exportDocument) and the copy reopened. Fields are tapped at
// their PDF rectangles (benchmarks/generate-fixtures.mjs, formsDocument).

import type { Device } from '@e2e-dev/mobile';
import type { App, Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import { pressEnter, typeText } from '../support/host';
import {
  backToList,
  button,
  expectEvent,
  expectPage,
  hold,
  lastEvent,
  LOAD_TIMEOUT,
  openEntry,
  openFromList,
  pagePoint,
  setFit,
} from '../support/viewer';

/** Field centres on page 1, in PDF points from the page's top-left. */
const FIELD = {
  name: { x: 350, y: 79 },
  agree: { x: 210, y: 280 },
  pro: { x: 310, y: 330 },
  country: { x: 300, y: 377 },
  postcode: { x: 260, y: 777 },
} as const;

const AS_LOADED =
  'fields 13: name= email=jan@example.com notes= agree=off plan=basic country=Poland colours=Green id=A-1234 phone= address.city= postcode= date= signature=unsigned';

/** Three rejected exports (a protected path, a directory, a bad name); a fourth for a downloaded form. */
const BAD_EXPORTS =
  /^bad: not-permitted: .* \| invalid-argument: .* \| invalid-argument: .*; keep\.txt kept$/;

async function tapField(app: App, screen: Screen, field: keyof typeof FIELD) {
  const { x, y } = FIELD[field];
  await screen.tapAt(await pagePoint(app, screen, x, y));
}

/**
 * Types into the focused field and ends the edit with return. iOS sends the
 * return inside the typed text: PDFKit's field editor is not one agent-device
 * can confirm a separate return key on.
 */
async function typeIntoField(device: Device, text: string) {
  await hold(1_000);
  if (device.unstable_raw.platform === 'ios') {
    await typeText(device, `${text}\n`);
  } else {
    await typeText(device, text);
    await pressEnter(device);
  }
}

/**
 * iOS: closes the keyboard if return left it open. Android closes its
 * editor and keyboard itself. isKeyboardShown fails while the keyboard is
 * still moving: read it again.
 */
async function closeKeyboard(device: Device) {
  if (device.unstable_raw.platform !== 'ios') return;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      if (await device.isKeyboardShown()) await device.dismissKeyboard();
      return;
    } catch {
      await hold(500);
    }
  }
  throw new Error('could not tell whether the keyboard is shown');
}

test('form fields filled by touch report onFormChange once per edit', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-forms');
  await expectPage(screen, 1, 2, LOAD_TIMEOUT);
  // Loading reports no change.
  await expect(lastEvent(screen)).not.toHaveText(/^form: /);
  // Text: reported once, when editing ends.
  await tapField(app, screen, 'name');
  await typeIntoField(device, 'Anna');
  await expectEvent(screen, 'form: name=Anna');
  // Android closes its editor (and keyboard) itself.
  await closeKeyboard(device);
  // Toggles: at once.
  await tapField(app, screen, 'agree');
  await expectEvent(screen, 'form: agree=on');
  await tapField(app, screen, 'pro');
  await expectEvent(screen, 'form: plan=pro');
  // A choice: Android lists the options; PDFKit shows a picker wheel,
  // reported as it turns.
  await tapField(app, screen, 'country');
  if (device.unstable_raw.platform === 'android') {
    await screen.getByText('Germany').tap();
  } else {
    // A swipe while the picker still slides in turns nothing.
    await expect(screen.getByRole('button', 'Done')).toBeVisible();
    await hold(1_000);
    await screen.swipe({
      from: { x: '50%', y: '93%' },
      to: { x: '50%', y: '89%' },
      duration: 800,
    });
  }
  await expectEvent(screen, 'form: country=Germany');
  if (device.unstable_raw.platform === 'ios') {
    await screen.getByRole('button', 'Done').tap();
    // A tap while the picker slides out can get lost.
    await expect(screen.getByRole('button', 'Done')).not.toBeVisible();
    await hold(1_000);
  }
  // Back to page 1's top (closing PDFKit's picker can leave the document
  // scrolled to its end), the whole page in view: at fit-width the field
  // at its bottom is below the view on a phone.
  await setFit(screen, 'Fit P');
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 2);
  await hold(1_000);
  // A field the keyboard covers: the document scrolls it above it.
  await tapField(app, screen, 'postcode');
  await typeIntoField(device, '00-950');
  await expectEvent(screen, 'form: postcode=00-950');
  await closeKeyboard(device);
  await button(screen, 'Fields').tap();
  await expectEvent(
    screen,
    /^fields 13: name=Anna .* agree=on plan=pro country=Germany .* postcode=00-950 /,
  );
  // Then from code: all values it sets, the reader's postcode kept, and no
  // onFormChange for them.
  await button(screen, 'Fill').tap();
  await expectEvent(screen, 'fill: done');
  await button(screen, 'Fields').tap();
  await expectEvent(
    screen,
    'fields 13: name=Ewa email=jan@example.com notes=First line/Second line agree=on plan=pro country=France colours=Blue id=A-1234 phone= address.city=Kraków postcode=00-950 date= signature=unsigned',
  );
});

test('form fields set from code, export rules, and the exported copy', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-forms');
  await expectPage(screen, 1, 2, LOAD_TIMEOUT);
  await button(screen, 'Fields').tap();
  await expectEvent(screen, AS_LOADED);
  // Rejected while the form is as loaded, when iOS exports a copy of the
  // file: an export into a directory used to delete it with its contents.
  await button(screen, 'Bad').tap();
  await expectEvent(screen, BAD_EXPORTS);
  // From code: no onFormChange; all values or none.
  await button(screen, 'Fill').tap();
  await expectEvent(screen, 'fill: done');
  await button(screen, 'Fields').tap();
  await expectEvent(
    screen,
    'fields 13: name=Ewa email=jan@example.com notes=First line/Second line agree=on plan=pro country=France colours=Blue id=A-1234 phone= address.city=Kraków postcode= date= signature=unsigned',
  );
  await button(screen, 'Bad').tap();
  await expectEvent(screen, BAD_EXPORTS);
  await button(screen, 'Fields').tap();
  await expectEvent(screen, /^fields 13: name=Ewa /);
  // Filling off: a tap on a field is a page tap and changes nothing.
  await button(screen, 'Touch on').tap();
  await expect(button(screen, 'Touch off')).toBeVisible();
  await tapField(app, screen, 'agree');
  await expectEvent(screen, /^tap: page 1 at /);
  await button(screen, 'Touch off').tap();
  await button(screen, 'Fields').tap();
  await expectEvent(screen, /^fields 13: .* agree=on /);
  // The exported copy has the values (iOS writes the file anew, so its
  // field order may differ).
  await button(screen, 'Export').tap();
  await expectEvent(screen, 'export: forms.pdf');
  await button(screen, 'Open').tap();
  await expectPage(screen, 1, 2, LOAD_TIMEOUT);
  await button(screen, 'Fields').tap();
  await expectEvent(
    screen,
    /^fields 13: (?=.*name=Ewa )(?=.*notes=First line\/Second line )(?=.*agree=on )(?=.*plan=pro )(?=.*country=France )(?=.*colours=Blue )(?=.*id=A-1234 )(?=.*address\.city=Kraków( |$)).*/,
  );
});

test('a downloaded form never writes the cached copy', async ({
  app,
  device,
  screen,
}) => {
  // onLoad's filePath is the cache's copy. Exports over it, or beside it
  // where another document's copy would be, are rejected: reopened, the
  // form is as served.
  await openEntry({ app, device, screen }, 'remote-forms');
  await expectPage(screen, 1, 2, LOAD_TIMEOUT);
  await button(screen, 'Fill').tap();
  await expectEvent(screen, 'fill: done');
  await button(screen, 'Bad').tap();
  await expectEvent(
    screen,
    /^bad: not-permitted: .* \| invalid-argument: .* \| invalid-argument: .* \| invalid-argument: .*; keep\.txt kept$/,
  );
  await backToList(screen);
  await openFromList(screen, 'remote-forms');
  await expectPage(screen, 1, 2, LOAD_TIMEOUT);
  await button(screen, 'Fields').tap();
  await expectEvent(screen, AS_LOADED);
});

test('a base64 form exports as document.pdf', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'base64-form');
  await expectPage(screen, 1, 2, LOAD_TIMEOUT);
  await button(screen, 'Export').tap();
  await expectEvent(screen, 'export: document.pdf');
});
