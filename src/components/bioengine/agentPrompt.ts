/**
 * The copy-into-your-agent prompts on the three BioEngine pages (set up a
 * worker, manage a worker, use deployed apps).
 *
 * Each prompt is deliberately one sentence that points at the skill, plus the
 * selected ids. Everything an agent needs to know about the task — what it can
 * do, how to find a token, when to ask before changing anything — lives in the
 * skill, so the page stays short and the knowledge stays in one place. If a
 * prompt seems to need another sentence, add it to the skill instead.
 *
 * The token is opt-in on every page: nothing is minted until the user ticks the
 * box. Without one the prompt is the single sentence: the skill's own token
 * section tells the agent where to find one, so the page does not repeat it.
 */

export const BIOENGINE_SKILL_URL = 'https://bioimage.io/skills/bioengine/SKILL.md';

/** `a`, `a and b`, `a, b and c`. */
export const joinIds = (ids: string[]): string =>
  ids.length <= 1 ? (ids[0] ?? '') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;

/**
 * @param task   completes "follow it to …", without a trailing full stop
 * @param token  the minted token, or '' when the box is unticked
 * @param tokenNote what the token is, e.g. "read-write for my workspace, valid for 12 hours"
 */
export const buildAgentPrompt = (task: string, token: string, tokenNote: string): string => {
  const sentence = `Read ${BIOENGINE_SKILL_URL} and follow it to ${task}.`;
  return token ? `${sentence}\n\nHYPHA_TOKEN=${token} (${tokenNote})` : sentence;
};
