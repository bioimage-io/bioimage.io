import React, { useState } from 'react';
import { Dialog as MuiDialog } from '@mui/material';
import { ClipboardDocumentCheckIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useHyphaStore } from '../store/hyphaStore';
import { ModelRunnerConnection } from '../hooks/useModelRunnerConnection';
import { missingReferencedFiles, describeMissingFiles } from '../utils/referencedFiles';
import { FORMAT_VALIDATION_AWAY, isServiceAway, ServiceAwayError } from '../utils/runAvailability';
import RunSplitButton from './RunSplitButton';
import RunLocationSettings from './RunLocationSettings';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import yaml from 'js-yaml';

interface ValidationResult {
  success: boolean;
  details: string;
}

// Define an interface for the expected RDF structure
interface RdfWithUploader {
  uploader?: { [key: string]: any; email?: string };
  [key: string]: any; // Allow other properties
}

interface ModelValidatorProps {
  /** The yaml, or how to get it when it is not on the page yet. */
  rdfContent?: string | (() => Promise<string>);
  isDisabled?: boolean;
  className?: string;
  onValidationComplete?: (result: ValidationResult) => void;
  /** Where it runs. The page's one connection, shared with Test model. */
  connection: ModelRunnerConnection;
  /**
   * The files the package actually contains, as package-relative paths.
   *
   * When given, validation first checks that every file the descriptor names is present and
   * refuses without calling the runner if any is not. The runner is sent the descriptor and
   * nothing else, so it cannot see the package: a descriptor naming `weights.pt` with no such
   * file loaded passed with a green tick and enabled the Upload button, and the contributor
   * learned about it from a reviewer or from a failed test run minutes later.
   *
   * Callers that do not have a file list omit this, and validation behaves exactly as before. One
   * that has to ask the storage for the list gives a function, called at each validation. Its paths
   * are compared exactly, while those of a chosen folder or zip may start with its name.
   */
  availableFiles?: string[] | (() => Promise<string[]>);
}

const ModelValidator: React.FC<ModelValidatorProps> = ({
  rdfContent,
  isDisabled,
  className = '',
  onValidationComplete,
  connection,
  availableFiles,
}) => {
  const { server, isLoggedIn, user } = useHyphaStore();
  const { activeRunner, hasAny, loading: runnersLoading, reportAway } = connection.modelRunners;
  /** The text the result is about. */
  const [validatedText, setValidatedText] = useState<string | null>(null);
  const [validationResult, setValidationResult] = useState<ValidationResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isResultOpen, setIsResultOpen] = useState(false);

  const handleValidate = async () => {
    if (!rdfContent || !server || !user?.email) return;

    setIsLoading(true);
    setIsResultOpen(false);
    
    let text: string | null = null;
    try {
      const runner = activeRunner;
      if (!runner) {
        throw new ServiceAwayError();
      }
      text = typeof rdfContent === 'string' ? rdfContent : await rdfContent();
      const show = (result: ValidationResult) => { setValidationResult(result); setValidatedText(text); };
      // Parse the RDF content and assert its type
      let rdfDict = yaml.load(text) as RdfWithUploader | null;
      
      // Ensure rdfDict is an object before modifying
      if (typeof rdfDict === 'object' && rdfDict !== null) {
        // Automatically set the uploader email
        rdfDict.uploader = {
          ...(rdfDict.uploader || {}), // Preserve existing uploader fields if any
          email: user.email 
        };
      } else {
        // Handle cases where rdfContent might not parse to an object
        console.warn("RDF content did not parse to an object or is null, cannot set uploader email.");
        // Set a default error or throw, depending on desired behavior
        const errorResult = {
          success: false,
          details: 'Invalid RDF format: Could not parse content.'
        };
        show(errorResult);
        setIsResultOpen(true);
        onValidationComplete?.(errorResult);
        setIsLoading(false);
        return; // Stop validation if RDF is invalid
      }

      // The package, before the descriptor. The runner only ever sees the descriptor, so a file
      // it names but the package lacks is invisible to it. Checked here, and the runner is not
      // called at all when something is missing: sending a package known to be incomplete to a
      // service and waiting for its verdict wastes the contributor's time either way.
      if (availableFiles) {
        const fromStorage = typeof availableFiles === 'function';
        const files = typeof availableFiles === 'function'
          ? await availableFiles().catch((error: unknown) => {
            console.error('Could not list the files:', error);
            // Not passed over: a pass would then say more than was checked.
            throw new Error('The files of this artifact could not be listed, so nobody can say whether one is missing. Please try again.');
          })
          : availableFiles;
        const missing = missingReferencedFiles(rdfDict, files, { exactPaths: fromStorage });
        if (missing.length > 0) {
          const missingResult = { success: false, details: describeMissingFiles(missing) };
          show(missingResult);
          setIsResultOpen(true);
          onValidationComplete?.(missingResult);
          setIsLoading(false);
          return;
        }
      }

      const result = await runner.validate({rdf_dict: rdfDict, _rkwargs: true}); // Pass the modified dictionary
      console.log("Validation result:", result);
      
      show(result);
      // A pass is said on the button and stands in nobody's way.
      setIsResultOpen(!result.success);
      onValidationComplete?.(result);
    } catch (err) {
      if (isServiceAway(err)) {
        // No verdict, so nothing to show: the button says that nobody answers.
        console.warn('Nobody answered the format validation:', err);
        reportAway();
        return;
      }
      const errorResult = {
        success: false,
        details: err instanceof Error ? err.message : 'Format validation failed due to an unknown error'
      };
      setValidationResult(errorResult);
      setValidatedText(text);
      setIsResultOpen(true);
      onValidationComplete?.(errorResult);
    } finally {
      setIsLoading(false);
    }
  };

  const isAway = isLoggedIn && !runnersLoading && !hasAny;
  // The edit page draws this button before the yaml has arrived. A press did nothing then.
  const buttonDisabled = isDisabled || isLoading || !isLoggedIn || runnersLoading || isAway || !rdfContent;
  const outcome = validationResult?.success ? 'passed' : 'failed';
  const isOutdated = typeof rdfContent === 'string' && rdfContent !== validatedText;

  return (
    <div className={className}>
      <RunSplitButton
        icon={<ClipboardDocumentCheckIcon />}
        label={!isLoggedIn ? 'Log in to validate' : isAway ? 'Format validation unavailable' : 'Validate format'}
        onRun={() => { void handleValidate(); }}
        disabled={buttonDisabled}
        hint={isAway ? FORMAT_VALIDATION_AWAY : 'Checks that bioimageio.yaml follows the format.'}
        state={isLoading
          ? { kind: 'running', text: 'Running', label: 'Format validation running' }
          : validationResult && {
            kind: isOutdated ? 'old' : outcome,
            text: isOutdated ? 'Out of date' : validationResult.success ? 'Passed' : 'Failed',
            label: `Format validation ${outcome}${isOutdated ? ', and the file has changed since' : ''}. Open the result.`,
            onOpen: () => setIsResultOpen(true),
          }}
        dialogTitle="Format validation"
        runLabel="Validate format"
      >
        <RunLocationSettings connection={connection} />
      </RunSplitButton>

      <MuiDialog
        open={isResultOpen && !!validationResult}
        onClose={() => setIsResultOpen(false)}
        maxWidth="md"
        fullWidth
        aria-labelledby="validation-result-title"
        PaperProps={{ sx: { borderRadius: '12px', m: { xs: 1.5, sm: 4 }, width: { xs: 'calc(100% - 24px)', sm: undefined } } }}
      >
        <div className="flex items-center justify-between gap-4 border-b border-gray-100 px-5 py-4">
          <h2 id="validation-result-title" className="flex items-center gap-2 text-base font-semibold text-gray-900">
            <span aria-hidden="true" className={`flex h-6 w-6 items-center justify-center rounded-full ${outcome === 'passed' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.25} d={outcome === 'passed' ? 'M5 13l4 4L19 7' : 'M6 18L18 6M6 6l12 12'} />
              </svg>
            </span>
            {`Format validation ${outcome}`}
          </h2>
          <button
            type="button"
            onClick={() => setIsResultOpen(false)}
            aria-label="Close validation results"
            className="-mr-1.5 rounded-md p-1.5 text-gray-400 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <div className="overflow-auto px-5 py-4">
          {validationResult && (
            <ReactMarkdown className="prose prose-sm max-w-none" remarkPlugins={[remarkGfm]}>
              {validationResult.details}
            </ReactMarkdown>
          )}
        </div>
      </MuiDialog>
    </div>
  );
};

export default ModelValidator;
