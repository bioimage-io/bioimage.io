import React from 'react';

interface ColabGuideProps {
  supportedFileTypes: string[];
  onClose: () => void;
}

const ColabGuide: React.FC<ColabGuideProps> = ({ supportedFileTypes, onClose }) => {
  const formatList = supportedFileTypes.map(ext => ext.replace('.', '').toUpperCase()).join(', ');

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
      <div className="bg-white rounded-2xl shadow-lg max-w-3xl w-full mx-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="p-6 border-b border-gray-200 sticky top-0 bg-white z-10 rounded-t-2xl">
          <div className="flex items-center justify-between">
            <div className="flex items-center">
              <div className="w-10 h-10 bg-gradient-to-r from-purple-500 to-pink-500 rounded-xl flex items-center justify-center mr-3">
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-gray-900">Getting Started with BioImage.IO Colab</h3>
            </div>
            <button
              onClick={onClose}
              className="text-gray-400 hover:text-gray-600 transition-colors"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6">
          {/* Introduction */}
          <div className="bg-gradient-to-r from-purple-50 to-pink-50 border border-purple-200 rounded-lg p-4">
            <p className="text-gray-700 leading-relaxed">
              <strong className="text-purple-900">BioImage.IO Colab</strong> is a browser-based tool for collaborative
              image annotation and AI model fine-tuning. Annotation runs entirely in your browser using Python via
              WebAssembly, and images, masks, and models are shared through Hypha Cloud artifacts.
            </p>
          </div>

          {/* Workflow sections */}
          <div className="space-y-4">
            <h4 className="text-lg font-semibold text-gray-800 mb-3">How It Works</h4>

            {/* Datasets */}
            <div className="flex items-start">
              <div className="flex-shrink-0 w-8 h-8 bg-gradient-to-r from-purple-600 to-pink-600 text-white rounded-lg flex items-center justify-center font-bold mr-3 text-sm">
                1
              </div>
              <div>
                <h5 className="font-semibold text-gray-800 mb-1">Create a Dataset</h5>
                <p className="text-sm text-gray-600">
                  From the Colab landing page, either <strong>mount a local folder</strong> of images (files stay on
                  your machine and are read directly by your browser, press and hold the folder button for a
                  drag-and-drop alternative) or <strong>create a cloud dataset</strong> and upload images to it. Both
                  paths land you on the dataset overview page.
                </p>
                <p className="text-sm text-gray-600 mt-2">
                  Supported formats: <strong>{formatList}</strong>
                </p>
                <p className="text-sm text-gray-600 mt-2">
                  Don't have images? <a href="https://github.com/bioimage-io/bioimageio-colab/releases/download/v0.1/hpa-dataset-v2-98-rgb.zip" className="text-purple-600 hover:text-purple-800 underline" target="_blank" rel="noopener noreferrer">Download an example dataset</a> to try it out.
                </p>
                <p className="text-sm text-gray-600 mt-2">
                  The HPA Demo Dataset is public: any logged-in user can open it straight from the{' '}
                  <strong>Shared with you</strong> list to try collaborative annotation and AI-assisted segmentation
                  without an invite. You can also download it from the dataset overview and host your own copy.
                </p>
              </div>
            </div>

            {/* Labels */}
            <div className="flex items-start">
              <div className="flex-shrink-0 w-8 h-8 bg-gradient-to-r from-purple-600 to-pink-600 text-white rounded-lg flex items-center justify-center font-bold mr-3 text-sm">
                2
              </div>
              <div>
                <h5 className="font-semibold text-gray-800 mb-1">Create Labels</h5>
                <p className="text-sm text-gray-600">
                  A dataset can hold one or more labels (Cell, Nucleus, whatever your task needs). Each label is its
                  own independent set of masks, so the same images can be annotated for several targets at once.
                  Create and manage labels from the Labels box on the dataset overview page. The same box shows
                  <strong> annotation progress</strong>: how many annotation files exist per image for the selected
                  label, updated automatically as your team saves work.
                </p>
              </div>
            </div>

            {/* Sharing */}
            <div className="flex items-start">
              <div className="flex-shrink-0 w-8 h-8 bg-gradient-to-r from-purple-600 to-pink-600 text-white rounded-lg flex items-center justify-center font-bold mr-3 text-sm">
                3
              </div>
              <div>
                <h5 className="font-semibold text-gray-800 mb-1">Share the Dataset</h5>
                <p className="text-sm text-gray-600">
                  Every dataset has one owner, and any number of managers and annotators. Managers can manage labels
                  and sharing, annotators can only annotate. Use the <strong>Share</strong> button to grant roles by
                  email, make the dataset public, or approve access requests from people who opened the link without
                  a role yet. The dialog always shows a QR code and a direct annotation link for the selected label,
                  so you can send collaborators straight into annotating.
                </p>
              </div>
            </div>

            {/* Uploading images */}
            <div className="flex items-start">
              <div className="flex-shrink-0 w-8 h-8 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-lg flex items-center justify-center font-bold mr-3 text-sm">
                4
              </div>
              <div>
                <h5 className="font-semibold text-gray-800 mb-1">Upload Images</h5>
                <p className="text-sm text-gray-600">
                  With a local folder mounted, images upload to the cloud one at a time as you open or annotate them,
                  so you only pay the upload cost for images you actually work on. Use <strong>Upload all</strong> in
                  the image list to upload everything at once instead.
                </p>
              </div>
            </div>

            {/* Annotating */}
            <div className="flex items-start">
              <div className="flex-shrink-0 w-8 h-8 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-lg flex items-center justify-center font-bold mr-3 text-sm">
                5
              </div>
              <div>
                <h5 className="font-semibold text-gray-800 mb-1">Annotate</h5>
                <p className="text-sm text-gray-600">
                  Open the annotator from a label's <strong>Annotate</strong> button, or share the annotation URL so
                  collaborators can jump straight into a label without visiting the overview page first. Manual
                  drawing tools are available immediately.
                </p>
                <p className="text-sm text-gray-600 mt-2">
                  Two AI tools sit at the bottom of the tools list: <strong>Interactive Segmentation</strong> draws a
                  box around one cell for a one-click mask, and <strong>Full Image Segmentation</strong> runs AI
                  segmentation across the whole image. Both warm up in the background and show a spinner until ready,
                  and neither overlaps an existing annotation. Use <strong>Enhance Contrast</strong> to visualize dim
                  features while you work. It only changes what you see: segmentation still runs on the raw image
                  unless you check "Use contrast enhanced image" in the Full Image Segmentation dialog.
                </p>
              </div>
            </div>

            {/* Train/test split */}
            <div className="flex items-start">
              <div className="flex-shrink-0 w-8 h-8 bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-lg flex items-center justify-center font-bold mr-3 text-sm">
                6
              </div>
              <div>
                <h5 className="font-semibold text-gray-800 mb-1">Set Up a Train/Test Split</h5>
                <p className="text-sm text-gray-600">
                  Click <strong>Train a model</strong> on a label to open its split builder. The image list on the left
                  groups into <strong>Train</strong>, <strong>Validation</strong>, and <strong>Unused</strong>{' '}
                  sections, click an image's badge to move it between sections, or use{' '}
                  <strong>Auto-distribute</strong> to fill a target train percentage automatically. Splits are named
                  and add-only: once you create one, you can extend it with more images later, but a train image can
                  never move to validation.
                </p>
              </div>
            </div>

            {/* Fine-tuning */}
            <div className="flex items-start">
              <div className="flex-shrink-0 w-8 h-8 bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-lg flex items-center justify-center font-bold mr-3 text-sm">
                7
              </div>
              <div>
                <h5 className="font-semibold text-gray-800 mb-1">Train and Use Your Model</h5>
                <p className="text-sm text-gray-600">
                  In the same split builder, pick a base model and click <strong>Start training</strong>. Training
                  needs densely annotated images: every object in each training image should have a mask. Track
                  progress on the dataset's <strong>Training runs</strong> page, and once a run shows{' '}
                  <strong>Checkpoint ready</strong>, click <strong>Use for annotation</strong> to send you back to the
                  annotator with that model active.
                </p>
              </div>
            </div>
          </div>

          {/* Important Notes */}
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
            <div className="flex items-start">
              <svg className="w-5 h-5 text-amber-600 mr-2 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L3.732 16.5c-.77.833.192 2.5 1.732 2.5z" />
              </svg>
              <div>
                <p className="font-semibold text-amber-800 mb-1">Important Notes</p>
                <ul className="text-sm text-amber-700 space-y-1">
                  <li>• You must be logged in to create datasets, share them, or annotate.</li>
                  <li>• Annotations and images are stored in Hypha Cloud artifacts, not on your machine.</li>
                  <li>• For a mounted local folder, keep this browser tab open while collaborators are annotating.</li>
                  <li>• The first time you mount a folder, Python packages are downloaded, which can take a moment.</li>
                  <li>• Local folder mounting works best in Chromium-based browsers (Chrome, Edge, Brave).</li>
                  <li>• In the annotation progress view, press and hold an image to compare it against its saved mask, release to go back.</li>
                </ul>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-gray-200 bg-gray-50 rounded-b-2xl">
          <button
            onClick={onClose}
            className="w-full px-4 py-2 bg-gradient-to-r from-purple-600 to-pink-600 text-white rounded-lg hover:from-purple-700 hover:to-pink-700 transition-all shadow-sm hover:shadow-md font-medium"
          >
            Got it!
          </button>
        </div>
      </div>
    </div>
  );
};

export default ColabGuide;
