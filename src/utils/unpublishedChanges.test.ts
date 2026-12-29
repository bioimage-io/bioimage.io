import {
  unpublishedChangesNotice, FILES_MAY_BE_CHANGED,
} from './unpublishedChanges';

const EDITOR = { canEdit: true, hasStagedEdit: true, viewingStaged: false };

describe('unpublishedChangesNotice', () => {
  // The requirement. Everything else in this file is detail.
  it('tells no non-editor anything, in any state', () => {
    [true, false].forEach(hasStagedEdit => {
      [true, false].forEach(viewingStaged => {
        expect(unpublishedChangesNotice({ canEdit: false, hasStagedEdit, viewingStaged }))
          .toBeNull();
      });
    });
  });

  it('says nothing to an editor when the model has no unpublished changes', () => {
    expect(unpublishedChangesNotice({ ...EDITOR, hasStagedEdit: false })).toBeNull();
  });

  it('marks the published page for an editor who has unpublished changes', () => {
    const notice = unpublishedChangesNotice(EDITOR);
    expect(notice).not.toBeNull();
    expect(notice!.heading).toBe('Unpublished changes');
    expect(notice!.actionTarget).toBe('staged');
  });

  it('marks the staged page as unpublished while an editor is reading it', () => {
    const notice = unpublishedChangesNotice({ ...EDITOR, viewingStaged: true });
    expect(notice).not.toBeNull();
    expect(notice!.heading).toBe('Unpublished changes');
    expect(notice!.actionTarget).toBe('published');
  });

  // A STAGED URL IS GUESSABLE. `/artifacts/<id>/stage` is six characters away from the published
  // URL, so the one state where a leak would be invisible to its author is a stranger who typed
  // it. The branch above returns null before anything else is read, and this names why.
  it('labels nothing for a stranger who opens the staged URL directly', () => {
    expect(unpublishedChangesNotice({ canEdit: false, hasStagedEdit: true, viewingStaged: true }))
      .toBeNull();
  });

  it('says in both notices what other people see', () => {
    const onPublished = unpublishedChangesNotice(EDITOR)!;
    const onStaged = unpublishedChangesNotice({ ...EDITOR, viewingStaged: true })!;
    expect(onPublished.body).toMatch(/what everyone else sees/);
    expect(onStaged.body).toMatch(/see the published details instead/);
  });

  // The details of the model page are the published ones. A file on it may not be, so no notice says so.
  it('does not claim the whole page is published, in either notice', () => {
    [true, false].forEach(viewingStaged => {
      const notice = unpublishedChangesNotice({ ...EDITOR, viewingStaged })!;
      expect(notice.body).toContain(FILES_MAY_BE_CHANGED);
    });
  });

  it('carries no em dash, en dash or semicolon', () => {
    [true, false].forEach(viewingStaged => {
      const notice = unpublishedChangesNotice({ ...EDITOR, viewingStaged })!;
      expect(notice.heading).not.toMatch(/[—–;]/);
      expect(notice.body).not.toMatch(/[—–;]/);
      expect(notice.actionLabel).not.toMatch(/[—–;]/);
    });
  });
});

// A MODEL FOUND ALREADY STAGED, which the design singles out: left that way by an API user or by
// the flow this page used to have. The editor who opens it did not make those changes and may
// never have seen them, so they need a way to deal with it without first adopting it as theirs.
describe('a staged edit this session did not start', () => {
  const found = { canEdit: true, hasStagedEdit: true, viewingStaged: false, startedHere: false };

  it('offers publish and discard', () => {
    expect(unpublishedChangesNotice(found)?.offers).toEqual(['publish', 'discard']);
  });

  it('says the changes were not made in this browser, because the editor did not make them', () => {
    expect(unpublishedChangesNotice(found)?.body).toMatch(/not made in this browser/i);
    // And it must NOT claim the editor saved them, which is the old wording.
    expect(unpublishedChangesNotice(found)?.body).not.toMatch(/changes you saved/i);
  });

  it('offers the same two while reading the staged version itself', () => {
    expect(unpublishedChangesNotice({ ...found, viewingStaged: true })?.offers)
      .toEqual(['publish', 'discard']);
  });

  // THE REASON AN EXPLICIT false IS REQUIRED. "Not made in this browser" is a claim about
  // provenance. Asserting it when the flag is simply absent can be false for an editor who saved
  // the changes minutes earlier, so an unknown provenance claims nothing and offers nothing.
  it('CONTROL an unknown provenance offers nothing and makes no claim about where they came from', () => {
    const unknown = { canEdit: true, hasStagedEdit: true, viewingStaged: false };
    const notice = unpublishedChangesNotice(unknown);
    expect(notice?.offers).toEqual([]);
    expect(notice?.body).not.toMatch(/not made in this browser/i);
    expect(notice?.body).toMatch(/changes you saved/i);
  });

  it('CONTROL an editor returning to their OWN saved work is offered nothing here', () => {
    const own = { canEdit: true, hasStagedEdit: true, viewingStaged: false, startedHere: true };
    expect(unpublishedChangesNotice(own)?.offers).toEqual([]);
  });

  // The design is explicit that a non-editor sees nothing, and a found-staged model must not be
  // the exception that leaks the existence of unpublished work.
  it('CONTROL a non-editor still sees nothing at all, even for a found staged edit', () => {
    expect(unpublishedChangesNotice({ ...found, canEdit: false })).toBeNull();
    expect(unpublishedChangesNotice({ ...found, canEdit: false, viewingStaged: true })).toBeNull();
  });

  it('carries no em dash, en dash or semicolon, like the rest of this file', () => {
    for (const viewingStaged of [false, true]) {
      const body = unpublishedChangesNotice({ ...found, viewingStaged })!.body;
      expect(body).not.toMatch(/[—–]/);
      expect(body).not.toMatch(/;/);
    }
  });
});
