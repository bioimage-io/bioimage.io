import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ExportModelDialog from './ExportModelDialog';

/**
 * Download without publishing. The package is built by the training service
 * and has a download link as soon as it is READY. Publishing (a draft in the
 * model collection, its files pushed into it) is a separate step the user may
 * not want, so Download stops at the built package, and Publish from there
 * goes on without building it a second time.
 */

jest.mock('../../utils/trainingServicePin', () => ({
  resolvePinnedTrainingService: jest.fn(),
}));
const { resolvePinnedTrainingService } = jest.requireMock('../../utils/trainingServicePin');

const READY = {
  status: 'READY',
  download_url: 'https://example.invalid/package.zip',
  size_bytes: 1000,
  files: [{ name: 'rdf.yaml', size: 10 }],
};

let svc: any;
let artifactManager: any;

const renderDialog = (user: any = { id: 'github|1', email: 'someone@example.org', name: 'Ada Lovelace' }) =>
  render(
    <MemoryRouter>
    <ExportModelDialog
      open
      onClose={() => {}}
      server={{}}
      artifactManager={artifactManager}
      user={user}
      datasetArtifactId="bioimage-io/annotation-abc"
      annotationLabel="cells"
      session={{ session_id: 's1', model_type: 'cpsam' }}
      onExported={() => {}}
    />
    </MemoryRouter>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  svc = {
    export_model: jest.fn().mockResolvedValue({ export_id: 'e1' }),
    get_export_status: jest.fn().mockResolvedValue(READY),
    push_export: jest.fn().mockResolvedValue(undefined),
  };
  resolvePinnedTrainingService.mockResolvedValue(svc);
  artifactManager = {
    read: jest.fn().mockResolvedValue({ config: {} }),
    create: jest.fn().mockResolvedValue({ id: 'bioimage-io/brave-otter' }),
    edit: jest.fn().mockResolvedValue(undefined),
    put_file: jest.fn().mockResolvedValue('https://example.invalid/put'),
  };
});

describe('the export dialog, download without publishing', () => {
  it('offers the download link once the package is built, and publishes nothing', async () => {
    renderDialog();
    await userEvent.click(screen.getByRole('button', { name: /^download package$/i }));
    const link = await screen.findByTestId('export-download-link', {}, { timeout: 5000 });
    expect(link).toHaveAttribute('href', READY.download_url);
    expect(svc.export_model).toHaveBeenCalledTimes(1);
    // Nothing published: no draft created, no files pushed.
    expect(artifactManager.create).not.toHaveBeenCalled();
    expect(svc.push_export).not.toHaveBeenCalled();
    expect(screen.getByText(/it is not published/i)).toBeInTheDocument();
  });

  it('publishes the built package from there without building it again', async () => {
    renderDialog();
    await userEvent.click(screen.getByRole('button', { name: /^download package$/i }));
    await screen.findByTestId('export-download-link', {}, { timeout: 5000 });
    await userEvent.click(screen.getByRole('button', { name: /^publish$/i }));
    await waitFor(() => expect(svc.push_export).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(svc.push_export.mock.calls[0][0]).toMatchObject({ export_id: 'e1' });
    expect(artifactManager.create).toHaveBeenCalledTimes(1);
    expect(svc.export_model).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/staged for review/i)).toBeInTheDocument();
  });

  it('Publish from the form still builds and publishes in one go', async () => {
    renderDialog();
    await userEvent.click(screen.getByRole('button', { name: /^publish$/i }));
    await waitFor(() => expect(svc.push_export).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(screen.queryByTestId('export-built')).toBeNull();
  });

  it('says so when the service gives no download link', async () => {
    svc.get_export_status.mockResolvedValue({ ...READY, download_url: undefined });
    renderDialog();
    await userEvent.click(screen.getByRole('button', { name: /^download package$/i }));
    expect(await screen.findByTestId('export-no-download', {}, { timeout: 5000 })).toBeInTheDocument();
  });

  // The service keeps the package six hours but mints the link with the
  // storage default of one hour, so the page must not promise six.
  it('says the link lasts one hour, which is how long the service mints it for', async () => {
    renderDialog();
    await userEvent.click(screen.getByRole('button', { name: /^download package$/i }));
    await screen.findByTestId('export-download-link', {}, { timeout: 5000 });
    expect(screen.getByText('(download link expires in 1 hour)')).toBeInTheDocument();
    expect(screen.queryByText(/6 hours/)).toBeNull();
  });

  it('creates one draft for a double press on Publish', async () => {
    renderDialog();
    await userEvent.click(screen.getByRole('button', { name: /^download package$/i }));
    await screen.findByTestId('export-download-link', {}, { timeout: 5000 });
    const publish = screen.getByRole('button', { name: /^publish$/i });
    publish.click();
    publish.click();
    await waitFor(() => expect(svc.push_export).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(artifactManager.create).toHaveBeenCalledTimes(1);
  });

  it('says a package built without an author is built again to publish, and leads back to name one', async () => {
    renderDialog({ id: 'github|1', email: 'someone@example.org' });
    await userEvent.click(screen.getByRole('button', { name: /^download package$/i }));
    await screen.findByTestId('export-download-link', {}, { timeout: 5000 });
    expect(screen.getByRole('button', { name: /^publish$/i })).toBeDisabled();
    expect(screen.getByTestId('author-needed')).toHaveTextContent('The package is then built again');
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByPlaceholderText('Author name')).toBeInTheDocument();
  });
});
