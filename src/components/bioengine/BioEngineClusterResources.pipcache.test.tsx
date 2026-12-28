import React from 'react';
import { render, screen } from '@testing-library/react';
import BioEngineClusterResources from './BioEngineClusterResources';

// The pip-cache cell on the cluster panel.
//
// bioengine 0.16.134 added ray_cluster.runtime_env_pip_cache and 0.16.135 gave
// it `scope`, a closed "cluster" | "head-only" | "none". The worker knows which
// nodes its configured cap actually reached and the dashboard does not, so the
// cell DISPLAYS the worker's own words (`state`, `detail`) instead of
// re-deriving anything from the mode. These cases pin that contract:
//
//   1. absent        an older worker loses the cell, rather than showing a blank one
//   2. applied       the size is shown and nothing warns
//   3. not applied   the worker's words appear as a chip, with `detail` as its title
//   4. unknown state a value this build has never seen renders VERBATIM, because the
//                    set is expected to grow (a "head-only" state is already proposed)
//                    and a renderer that only knows two values must not drop the third
//   5. no size       the cell says so rather than printing "undefined GB"
//
// No live worker can serve case 2 or 3 today: the deployed workers predate
// 0.16.134, so the field is absent on all of them and only case 1 is reachable
// against the real cluster. That is why this is a render test rather than a
// browser test against a worker.

const baseProps = {
  workerMode: 'slurm',
  currentTime: 1_700_000_000_000,
  formatTimeInfo: () => ({ formattedTime: 'some time', uptime: 'a while' }),
};

const renderWith = (pipCache?: Record<string, unknown>) =>
  render(
    <BioEngineClusterResources
      {...baseProps}
      rayCluster={{
        head_address: '10.0.0.1:6379',
        mode: 'slurm',
        cluster: {},
        nodes: {},
        ...(pipCache ? { runtime_env_pip_cache: pipCache } : {}),
      }}
    />,
  );

describe('pip cache cell', () => {
  it('is absent entirely when the worker does not report the field', () => {
    renderWith(undefined);
    expect(screen.queryByText('Pip Cache')).not.toBeInTheDocument();
    // The control: the panel DID render, so the absence above is the field's
    // and not a failed render.
    expect(screen.getByText('Head Address')).toBeInTheDocument();
  });

  it('is absent when the field is present but says nothing usable', () => {
    renderWith({});
    expect(screen.queryByText('Pip Cache')).not.toBeInTheDocument();
    expect(screen.getByText('Head Address')).toBeInTheDocument();
  });

  // The merged single-machine payload at 0398d275: scope "cluster" is the only
  // one that sends state "applied", so the word is true where it appears.
  it('states the applied case rather than leaving it to be inferred', () => {
    renderWith({
      size_gb: 30,
      requested: null,
      applied: true,
      scope: 'cluster',
      state: 'applied',
      detail: null,
    });
    expect(screen.getByText('Pip Cache')).toBeInTheDocument();
    expect(screen.getByText('30 GB configured')).toBeInTheDocument();
    // Shown, not inferred from the absence of a chip.
    expect(screen.getByText('applied')).toBeInTheDocument();
    // Absence, so the applied case cannot be confused with the others.
    expect(screen.queryByText('not applied')).not.toBeInTheDocument();
    expect(screen.queryByText(/head node only/)).not.toBeInTheDocument();
    // And the bare figure, which would read as the cap in force, is not used
    // even here where it happens to be in force.
    expect(screen.queryByText(/^30 GB$/)).not.toBeInTheDocument();
  });

  it('shows the worker words and the reason when the cap was not applied', () => {
    renderWith({
      size_gb: 30,
      requested: null,
      applied: false,
      state: 'not applied',
      detail: 'the Ray pods are created by the cluster operator',
    });
    expect(screen.getByText('30 GB configured')).toBeInTheDocument();
    expect(screen.getByText('not applied')).toBeInTheDocument();
    // VISIBLE, not a title attribute: a title is unreachable by keyboard and by
    // touch, and this reason is the most useful text the field carries.
    expect(
      screen.getByText('the Ray pods are created by the cluster operator'),
    ).toBeInTheDocument();
  });

  it('renders a state value it has never seen, verbatim', () => {
    renderWith({
      size_gb: 30,
      applied: false,
      state: 'applied on the head node only',
      detail: 'the compute-node raylets start under apptainer exec --cleanenv',
    });
    expect(screen.getByText('applied on the head node only')).toBeInTheDocument();
    expect(
      screen.getByText('the compute-node raylets start under apptainer exec --cleanenv'),
    ).toBeInTheDocument();
  });

  // THE MERGED SLURM PAYLOAD, read from bioengine 0398d275 (0.16.135), where
  // PIP_CACHE_SCOPES maps slurm -> "head-only". This is the case the whole row
  // exists for: the configured cap governs the head node and the compute-node
  // raylets, where replicas actually run, keep Ray's own 10 GB. The worker now
  // says that itself, so the cell has to SHOW it rather than imply enforcement.
  it('shows the head-only state and its reason on the merged SLURM payload', () => {
    const detail =
      "the cap governs the head node only: the compute-node raylets are launched under " +
      "`apptainer exec --cleanenv`, which is not given RAY_RUNTIME_ENV_PIP_CACHE_SIZE_GB, " +
      "so they keep Ray's own default of 10 GB and that is the figure to size compute-node " +
      'scratch from';
    renderWith({
      size_gb: 30,
      requested: null,
      applied: false,
      scope: 'head-only',
      state: 'applied on the head node only',
      detail,
    });
    expect(screen.getByText('30 GB configured')).toBeInTheDocument();
    expect(screen.getByText('applied on the head node only')).toBeInTheDocument();
    // The reason is the actionable part: it names 10 GB. Visible, not a title.
    expect(screen.getByText(detail)).toBeInTheDocument();
    // It must not read as the cluster's cap, and must not read as plain "applied".
    expect(screen.queryByText(/^30 GB$/)).not.toBeInTheDocument();
    expect(screen.queryByText('applied')).not.toBeInTheDocument();
  });

  it('does not print undefined when the size is missing', () => {
    renderWith({ applied: false, state: 'not applied' });
    expect(screen.getByText('Pip Cache')).toBeInTheDocument();
    expect(screen.getByText('size not reported')).toBeInTheDocument();
    expect(screen.queryByText('undefined GB')).not.toBeInTheDocument();
  });
});
