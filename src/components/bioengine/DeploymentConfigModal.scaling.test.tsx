import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DeploymentConfigModal from './DeploymentConfigModal';
import { useHyphaStore } from '../../store/hyphaStore';

jest.mock('../../store/hyphaStore');

// The worker refuses a deploy with the name that Ray Serve retired, so the only
// example this dialog offers must not use it.
const RETIRED = 'target_num_ongoing_requests_per_replica';
const CURRENT = 'target_ongoing_requests';

describe('the config modal placeholder', () => {
  const open = () => {
    (useHyphaStore as unknown as jest.Mock).mockReturnValue({
      isLoggedIn: true,
      server: { getService: jest.fn().mockResolvedValue({ read: jest.fn().mockResolvedValue({}) }) },
    });
    return render(
      <DeploymentConfigModal
        isOpen
        onClose={() => {}}
        onDeploy={() => {}}
        artifactId="bioimage-io/model-runner"
        initialMode={null}
        bioengineApps={{
          'model-runner': { status: 'RUNNING', version: '2.10.4', artifact_id: 'bioimage-io/model-runner' },
        }}
        initialApplicationId="model-runner"
      />,
    );
  };

  /** Render, then open the advanced section the field lives behind. */
  const scalingBox = async () => {
    open();
    await userEvent.click(await screen.findByText('Show Advanced Parameters'));
    const label = await screen.findByText('Replica Scaling (JSON)');
    const box = label.closest('div')?.querySelector('textarea');
    if (!box) throw new Error('no textarea beside the Replica Scaling label');
    return box as HTMLTextAreaElement;
  };

  afterEach(() => jest.resetAllMocks());

  it('shows an example using the current key, not the retired one', async () => {
    const box = await scalingBox();
    const ph = box.getAttribute('placeholder') ?? '';
    // Guard the premise first: an empty placeholder would pass the negative
    // assertion on its own.
    expect(ph.length).toBeGreaterThan(40);
    expect(ph).toContain(CURRENT);
    expect(ph).not.toContain(RETIRED);
  });

  it('says a class left out keeps its decorator scaling, not one fixed replica', async () => {
    const box = await scalingBox();
    // The help text is the paragraph right under the textarea.
    const help = box.parentElement?.querySelector('p')?.textContent ?? '';
    // Premise: the paragraph was found and is the scaling help, not some other <p>.
    expect(help).toContain('mutually exclusive');
    expect(help).not.toMatch(/default of one fixed replica/);
    expect(help).toMatch(/decorator declares, and run at one fixed replica only if it declares neither/);
  });

  it('shows each entry setting exactly one of the two mutually exclusive forms', async () => {
    // The worker refuses an entry that sets both, or neither, so an example
    // doing it would be refused just as surely as the wrong key name.
    const box = await scalingBox();
    const parsed = JSON.parse(box.getAttribute('placeholder') as string);
    const entries = Object.values(parsed) as Record<string, unknown>[];
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const sets = ['num_replicas', 'autoscaling_config'].filter(k => k in entry);
      expect(sets).toHaveLength(1);
    }
  });
});
