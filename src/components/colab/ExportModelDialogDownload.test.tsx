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

  describe('a package that was built without an author', () => {
    const described = 'name: Nuclei\nauthors:\n- name: BioEngine user\nlicense: BSD-3-Clause\nscale: 1.0\n';
    /** What lies in the draft, and every file pushed or written into it, in order. */
    let draft: string;
    let order: string[];
    const realFetch = global.fetch;
    beforeEach(() => {
      draft = described;
      order = [];
      svc.get_export_status.mockResolvedValue({ ...READY, files: [{ name: 'model_weights.pth', size: 9 }, { name: 'rdf.yaml', size: 1 }] });
      svc.push_export.mockImplementation(async ({ files }: any) => { order.push(`push ${Object.keys(files)}`); });
      artifactManager.get_file = jest.fn().mockResolvedValue('https://example.invalid/get');
      global.fetch = jest.fn(async (_url: string, init?: any) => {
        if (init?.method === 'PUT') { draft = init.body; order.push('write rdf.yaml'); }
        return { ok: true, status: 200, text: async () => draft };
      }) as any;
    });
    afterEach(() => { global.fetch = realFetch; });
    const publish = () => screen.getByRole('button', { name: 'Add authors and publish' });
    const buildThenName = async () => {
      renderDialog({ id: 'github|1', email: 'someone@example.org' });
      expect(screen.getByRole('button', { name: /^publish$/i })).toBeDisabled();
      await userEvent.click(screen.getByRole('button', { name: /^download package$/i }));
      await screen.findByTestId('export-download-link', {}, { timeout: 5000 });
      expect(publish()).toBeDisabled();
      expect(screen.getByTestId('author-needed')).toHaveTextContent('The package is not built again.');
      await userEvent.type(screen.getByPlaceholderText('Author name'), 'Ada Lovelace');
      await userEvent.click(publish());
    };

    it('asks for one there and publishes without a second build', async () => {
      await buildThenName();
      expect(await screen.findByText(/staged for review/i, {}, { timeout: 5000 })).toBeInTheDocument();
      expect(svc.export_model).toHaveBeenCalledTimes(1);
      // The small file first, and the weights only once it names the author.
      expect(order).toEqual(['push rdf.yaml', 'write rdf.yaml', 'push model_weights.pth']);
      expect(draft).toBe('name: Nuclei\nauthors:\n  - name: Ada Lovelace\nlicense: BSD-3-Clause\nscale: 1.0\n');
      expect(artifactManager.get_file).toHaveBeenCalledWith(expect.objectContaining({ artifact_id: 'bioimage-io/brave-otter', stage: true }));
      expect(artifactManager.create.mock.calls[0][0].manifest.authors).toEqual([{ name: 'Ada Lovelace', affiliation: '' }]);
      // The file built before does not name the author, so it is not offered any more.
      expect(screen.queryByRole('link', { name: 'Download package' })).toBeNull();
    });

    it('moves no weights when the description cannot be read, and goes on from the built package in the same draft', async () => {
      const works = global.fetch;
      global.fetch = jest.fn(async () => ({ ok: false, status: 403 })) as any;
      await buildThenName();
      expect(await screen.findByText(/^The package is built, but it could not be published\. The reason given: Could not read rdf\.yaml/, {}, { timeout: 5000 })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Back to the package' }));
      expect(order).toEqual(['push rdf.yaml']);
      expect(screen.getByTestId('export-download-link')).toBeInTheDocument();
      expect(screen.getByPlaceholderText('Author name')).toHaveValue('Ada Lovelace');

      global.fetch = works;
      await userEvent.click(publish());
      expect(await screen.findByText(/staged for review/i, {}, { timeout: 5000 })).toBeInTheDocument();
      expect(order).toEqual(['push rdf.yaml', 'push rdf.yaml', 'write rdf.yaml', 'push model_weights.pth']);
      expect(artifactManager.create).toHaveBeenCalledTimes(1);
      expect(svc.export_model).toHaveBeenCalledTimes(1);
    });

    it('keeps the download when the weights could not be moved, and can build again', async () => {
      svc.push_export.mockImplementation(async ({ files }: any) => { if (files['model_weights.pth']) throw new Error('storage is down'); });
      await buildThenName();
      await userEvent.click(await screen.findByRole('button', { name: 'Back to the package' }, { timeout: 5000 }));
      expect(screen.getByTestId('export-download-link')).toBeInTheDocument();
      await userEvent.click(publish());
      await userEvent.click(await screen.findByRole('button', { name: 'Build it again' }, { timeout: 5000 }));
      expect(screen.getByLabelText('Model name')).toBeInTheDocument();
    });

    it('writes the description without a content type, which the address was not signed for', async () => {
      await buildThenName();
      await screen.findByText(/staged for review/i, {}, { timeout: 5000 });
      const put = (global.fetch as jest.Mock).mock.calls.find(([, init]) => init?.method === 'PUT')!;
      expect(put[1].headers).toEqual({ 'Content-Type': '' });
    });

    it('offers only a new build when the service has removed the package', async () => {
      svc.push_export.mockRejectedValue(new Error("The package of export 'e1' is gone: old packages are removed."));
      await buildThenName();
      expect(await screen.findByText(/has removed this package to free its disk\. Build it again/, {}, { timeout: 5000 })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Back to the package' })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Build it again' }));
      expect(screen.getByLabelText('Model name')).toBeInTheDocument();
    });
  });
});
