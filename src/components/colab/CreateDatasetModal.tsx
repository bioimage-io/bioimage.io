import React, { useEffect, useId, useState } from 'react';
import { COLLECTION_ID } from './datasetApi';
import { registerDataset } from './brokerApi';

export interface CreateDatasetModalProps {
  server: any;
  user: any;
  artifactManager: any;
  onClose: () => void;
  onCreated: (artifactId: string) => void;
}

/**
 * Probes `bioimage-io/{alias}` for up to 5 randomly-generated aliases, same
 * pattern as SessionModal.tsx's generateUniqueAlias — a failed `read` means
 * the alias is free.
 */
async function generateUniqueAlias(artifactManager: any): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const alias = `annotation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      await artifactManager.read({ artifact_id: `bioimage-io/${alias}`, stage: true, _rkwargs: true });
    } catch {
      return alias;
    }
  }
  throw new Error('Could not generate a unique dataset alias after 5 attempts.');
}

// A name and a description, nothing else. The images are added afterwards, on
// the dataset's own page.
const CreateDatasetModal: React.FC<CreateDatasetModalProps> = ({
  server,
  user,
  artifactManager,
  onClose,
  onCreated,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [step, setStep] = useState<'configure' | 'creating'>('configure');
  const [error, setError] = useState<string | null>(null);

  const createDataset = async (): Promise<string> => {
    const alias = await generateUniqueAlias(artifactManager);
    const artifactId = `bioimage-io/${alias}`;

    const manifest: Record<string, unknown> = { name, description };
    if (user?.id) manifest.created_by = user.id;
    if (user?.id || user?.email) manifest.owner = { id: user?.id, email: user?.email };

    const createKwargs: Record<string, unknown> = {
      parent_id: COLLECTION_ID,
      alias,
      manifest,
      type: 'dataset',
      stage: true,
    };
    if (user?.id && user.id.trim().toLowerCase() !== 'anonymous') {
      createKwargs.config = { permissions: { [user.id]: '*' } };
    }
    await artifactManager.create({ ...createKwargs, _rkwargs: true });

    return artifactId;
  };

  const handleCreate = async () => {
    if (!name.trim()) {
      setError('Please name your dataset.');
      return;
    }
    if (!user?.email || !artifactManager) {
      setError('You must be logged in to create a dataset.');
      return;
    }

    setStep('creating');
    setError(null);

    try {
      const artifactId = await createDataset();
      await registerDataset(server, artifactId);
      onCreated(artifactId);
    } catch (err) {
      setError((err as Error).message || 'Failed to create dataset.');
      setStep('configure');
    }
  };

  const isDisabled = !name.trim();

  // Every other overlay on the site closes on Escape, so a person expects it
  // here. The condition is the SAME as the backdrop's below (`step ===
  // 'configure'`) rather than an unconditional close: once creation is under
  // way the artifact and the broker registration are already in flight, and
  // taking the dialog away would leave the user with no sight of either.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && step === 'configure') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [step, onClose]);

  // The fields had a visible <label> and no association to the control,
  // so the accessible name was empty: a screen reader announced them unnamed,
  // and an accessible-name locator could not reach them at all.
  const fieldId = useId();
  const nameId = `${fieldId}-name`;
  const descriptionId = `${fieldId}-description`;

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50"
      onClick={step === 'configure' ? onClose : undefined}
    >
      <div className="bg-white rounded-2xl shadow-lg max-w-lg w-full mx-4" onClick={(e) => e.stopPropagation()}>
        <div className="p-6 border-b border-gray-200 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900">Create dataset</h2>
          {step === 'configure' && (
            <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 transition-colors">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        <div className="p-6 space-y-4">
          {step === 'configure' ? (
            <>
              <div>
                <label htmlFor={nameId} className="block text-sm font-medium text-gray-700 mb-1.5">Name</label>
                <input
                  id={nameId}
                  type="text"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                  placeholder="e.g., Cell segmentation project"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoFocus
                />
              </div>

              <div>
                <label htmlFor={descriptionId} className="block text-sm font-medium text-gray-700 mb-1.5">
                  Description <span className="text-gray-400 font-normal">(optional)</span>
                </label>
                <textarea
                  id={descriptionId}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                  placeholder="Brief description of your annotation project"
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              {error && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">{error}</div>
              )}

              <div>
                <button
                  onClick={handleCreate}
                  disabled={isDisabled}
                  className="w-full px-6 py-3 bg-gradient-to-r from-purple-600 to-pink-600 text-white rounded-xl hover:from-purple-700 hover:to-pink-700 disabled:from-gray-400 disabled:to-gray-500 disabled:cursor-not-allowed font-medium shadow-sm hover:shadow-md active:scale-[0.98] transition-all"
                >
                  Create dataset
                </button>
              </div>
            </>
          ) : (
            <div className="text-center py-8">
              <div className="w-16 h-16 border-4 border-purple-600 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
              <h3 className="text-base font-semibold text-gray-800 mb-1">Creating dataset...</h3>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CreateDatasetModal;
