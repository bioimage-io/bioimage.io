import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AppDeploymentsStatusDialog from './AppDeploymentsStatusDialog';

// The worker refuses a deploy whose autoscaling_config has a key that Ray Serve
// does not know, so the name of the target decides whether autoscaling can be
// switched on at all.
const RETIRED = 'target_num_ongoing_requests_per_replica';

const openDialog = async (scaling?: Record<string, unknown>) => {
  const updateAppScaling = jest.fn().mockResolvedValue({});
  render(
    <AppDeploymentsStatusDialog
      isOpen
      onClose={() => {}}
      applicationId="app-1"
      bioengineVersion="0.16.207"
      fetchApplicationStatus={jest.fn().mockResolvedValue({
        artifact_id: 'ws/test-app',
        deployments: { Infer: { logs: {}, replica_states: { RUNNING: 1 } } },
        ...(scaling ? { scaling } : {}),
      })}
      updateAppScaling={updateAppScaling}
    />,
  );
  await waitFor(() => expect(screen.getByText('Replica scaling')).toBeTruthy());
  return updateAppScaling;
};

it('sends the name of the target that Ray Serve knows', async () => {
  const updateAppScaling = await openDialog();
  fireEvent.click(screen.getByRole('switch'));
  await waitFor(() => expect(screen.getByText('Min replicas')).toBeTruthy());
  fireEvent.click(screen.getByText('Save settings'));
  await waitFor(() => expect(updateAppScaling).toHaveBeenCalled());
  const sent = JSON.stringify(updateAppScaling.mock.calls[0]);
  expect(sent).toContain('"target_ongoing_requests":');
  expect(sent).not.toContain(RETIRED);
});

it.each(['target_ongoing_requests', RETIRED])('shows a target stored as %s', async (key) => {
  await openDialog({ Infer: { autoscaling_config: { min_replicas: 1, max_replicas: 3, [key]: 7 } } });
  fireEvent.click(await screen.findByText('Show advanced'));
  await waitFor(() => expect(screen.getByDisplayValue('7')).toBeTruthy());
});
