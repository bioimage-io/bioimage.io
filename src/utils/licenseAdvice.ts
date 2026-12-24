/**
 * What to tell a contributor whose license is not an SPDX identifier.
 *
 * WHY THIS EXISTS. A package declaring `license: MY-OWN-LICENSE` validated as
 * "Validation Passed" with a warning row reading `Unknown license id 'MY-OWN-LICENSE'.`, and the
 * Upload button enabled. A pass with a warning beside it reads as a pass. The only hint about the
 * allowed values was the form's dropdown.
 *
 * THE DECISION: warn clearly, do not block.
 *
 *   - Blocking would change what the site accepts, which is a policy change rather than a wording
 *     fix. The reviewers decide what licenses the collection carries, and refusing an upload at
 *     the door takes that decision away from them and gives it to this page.
 *   - A non-SPDX string is not always a mistake. A custom or newly published license exists before
 *     SPDX lists it, and a contributor in that position needs a route through, not a wall.
 *   - What was actually missing is the consequence. "Unknown license id" states a fact and leaves
 *     the contributor to guess whether it matters. It does matter, and saying so costs nothing.
 *
 * So the warning names what will happen and what to do, and the upload still proceeds.
 */

/**
 * Advice for a license value, or null when there is nothing useful to say.
 *
 * `knownIds` is the SPDX list as fetched. **An empty list means the list is not loaded, not that
 * every license is unknown**: on a failed fetch this returns null rather than warning about a
 * license it cannot judge. Reporting an unverified thing as a fault is the same error as reporting
 * it as fine, and here it would accuse a correct file.
 */
export function licenseAdvice(
  license: unknown,
  knownIds: readonly string[] | null | undefined,
): string | null {
  const value = typeof license === 'string' ? license.trim() : '';
  if (!value) return null;                       // a missing license is the validator's business
  if (!knownIds || knownIds.length === 0) return null;   // list unavailable, so nothing is known

  const known = new Set(knownIds);
  if (known.has(value)) return null;

  // Case is part of an SPDX identifier, so `mit` is not `MIT`. Say so specifically when that is
  // all that is wrong, because it is a one-character fix and a generic warning hides it.
  const exact = knownIds.find((id) => id.toLowerCase() === value.toLowerCase());
  if (exact) {
    return `The license "${value}" is written with the wrong capitalisation. `
      + `SPDX identifiers are case-sensitive, so use "${exact}".`;
  }

  return `The license "${value}" is not an SPDX identifier. `
    + 'Reviewers are likely to ask you to change it before the model is accepted, '
    + 'so pick one from the list, for example CC-BY-4.0 or MIT.';
}
