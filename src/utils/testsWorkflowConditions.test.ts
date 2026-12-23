/**
 * The Tests workflow's step conditions, asserted against the file.
 *
 * WHAT THIS IS AND IS NOT. It reads `.github/workflows/tests.yml` and checks the shape of the
 * conditions. It does NOT run the workflow, so it cannot show a step conclusion from a real run:
 * it is a regression guard against someone dropping the install guard or adding a condition to
 * the two punctuation steps, not evidence that a failed install really leaves the later steps
 * skipped. GitHub's own `if` evaluation is what decides that, and nothing in this repository can
 * exercise it.
 *
 * WHY THE CONDITIONS ARE WHAT THEY ARE, in one line each, so a reader of a failure knows which
 * property broke:
 *
 *   !cancelled()                            three independent checks report on ONE run instead of
 *                                           the first failure hiding the other two
 *   steps.install.outcome == 'success'      but none of them runs without node_modules, where the
 *                                           failure would read as "react-scripts not found"
 *   no condition on the punctuation steps   the dash check's green means nothing until its
 *                                           self-test has run, so it must stay skipped after one
 *
 * WHY THE CONDITION IS COMPARED AS A WHOLE STRING. An earlier version of this file checked for
 * `!cancelled()`, the install clause and `&&` as three independent substrings. That passes on a
 * wrong combination of the right pieces: `!cancelled() || steps.install.outcome == 'success' &&
 * true` contains all three and, because `&&` binds tighter than `||`, is true whenever the run is
 * not cancelled, so the guarded step would run after a failed install. That is the defect this
 * file exists to prevent, and the substring version did not catch it.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
}

interface Workflow {
  on: {
    pull_request: null;
    push: { branches: string[] };
    workflow_dispatch: null;
  };
  jobs: Record<string, { steps: WorkflowStep[] }>;
}

const workflowPath = join(__dirname, '..', '..', '.github', 'workflows', 'tests.yml');
const workflow = load(readFileSync(workflowPath, 'utf8')) as Workflow;
const checksSteps = workflow.jobs.checks.steps;
const stepNamed = (name: string): WorkflowStep => {
  const found = checksSteps.find((s) => s.name === name);
  if (!found) {
    throw new Error(
      `the checks job has no step named "${name}". Steps present: ` +
        checksSteps.map((s) => s.name ?? '(unnamed)').join(', '),
    );
  }
  return found;
};

describe('the Tests workflow checks job', () => {
  it('has the steps this test is about, so a rename fails here rather than passing vacuously', () => {
    expect(checksSteps.length).toBeGreaterThan(5);
    for (const name of [
      'Install dependencies',
      'Punctuation check self-test',
      'No em dashes in user-visible text',
      'Type check src/',
      'Test suite',
    ]) {
      expect(stepNamed(name).name).toBe(name);
    }
  });

  it('gives the install step an id, because the conditions below name it', () => {
    expect(stepNamed('Install dependencies').id).toBe('install');
  });

  it.each(['Type check src/', 'Test suite'])(
    'runs "%s" after an earlier failure but not after a failed install',
    (name) => {
      // THE WHOLE STRING, not three independent substring checks.
      //
      // Checking the pieces separately passes on a wrong combination of the right pieces, which
      // is the defect this guard exists to stop. Measured: changing this very condition to
      // `!cancelled() || steps.install.outcome == 'success' && true` left all six cases green,
      // and because `&&` binds tighter than `||` that expression is true whenever the run is not
      // cancelled, so the step would run after a failed install. That is exactly the three-red-
      // steps bug. All three substrings are present in it, so nothing short of the whole
      // expression can tell the two apart.
      expect(stepNamed(name).if).toBe("${{ !cancelled() && steps.install.outcome == 'success' }}");
    },
  );

  it('leaves the two punctuation steps unconditional, which is deliberate', () => {
    // A green dash check means nothing until the self-test has shown the checker can still go red,
    // so the dash check must stay skipped when the self-test fails. Adding `!cancelled()` here
    // would report a green that was never earned.
    expect(stepNamed('Punctuation check self-test').if).toBeUndefined();
    expect(stepNamed('No em dashes in user-visible text').if).toBeUndefined();
  });

  it('does not change when the workflow runs, so adding a check cannot widen its triggers', () => {
    // RENAMED, because the case this replaced was called "keeps the workflow advisory" and did
    // not test that. It asserted that the file does not contain the string `exit 1 # required`,
    // which nothing would ever write, and that there are at least two jobs. Neither would change
    // if the workflow stopped being advisory, so it was a green that meant nothing.
    //
    // Whether a check is REQUIRED is a branch-protection setting on GitHub, not a property of
    // this file, so no test here can assert it. What this file does control is when the workflow
    // runs, and that is asserted exactly.
    expect(Object.keys(workflow.on)).toEqual(['pull_request', 'push', 'workflow_dispatch']);
    expect(workflow.on.push.branches).toEqual(['main']);
  });
});
