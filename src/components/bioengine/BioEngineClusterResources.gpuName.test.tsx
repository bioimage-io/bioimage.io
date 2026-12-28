import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import BioEngineClusterResources from './BioEngineClusterResources';

// `accelerator_type` is the label Ray schedules on, not the device: Ray shortens
// it, and on a vGPU slice it names the whole card. `gpu_device_name` is the device.
const show = (node: Record<string, unknown>) => {
  render(
    <BioEngineClusterResources
      workerMode="external-cluster"
      currentTime={1_700_000_000_000}
      formatTimeInfo={() => ({ formattedTime: 'some time', uptime: 'a while' })}
      rayCluster={{
        head_address: '10.0.0.1:6379',
        mode: 'external-cluster',
        cluster: {},
        nodes: { n1: { node_ip: '10.0.0.2', total_gpu: 1, available_gpu: 1, ...node } },
      } as any}
    />,
  );
  fireEvent.click(screen.getByText(/Nodes \(1\)/));
};

describe('the GPU of a node', () => {
  it('is named by its device, beside the label Ray uses', () => {
    show({ gpu_device_name: 'NVIDIA A40-16C', accelerator_type: 'A40' });
    expect(screen.getByText('NVIDIA A40-16C')).toBeInTheDocument();
    expect(screen.getByText('A40')).toBeInTheDocument();
  });

  it('falls back to the label when an older worker sends no device name', () => {
    show({ accelerator_type: 'A40' });
    expect(screen.getByText('A40')).toBeInTheDocument();
    expect(screen.queryByText('GPU:')).not.toBeInTheDocument();
  });

  it('shows neither for a node that reports NA', () => {
    show({ gpu_device_name: 'NA', accelerator_type: 'NA', total_gpu: 0 });
    expect(screen.getByText(/10\.0\.0\.2/)).toBeInTheDocument();
    expect(screen.queryByText('NA')).not.toBeInTheDocument();
  });
});
