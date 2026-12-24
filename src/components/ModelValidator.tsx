import React, { useState, useEffect, useRef } from 'react';
import { useHyphaStore } from '../store/hyphaStore';
import { useModelRunners, UseModelRunnersResult } from '../hooks/useModelRunners';
import { missingReferencedFiles, describeMissingFiles } from '../utils/referencedFiles';
import RunnerSiteToggle from './RunnerSiteToggle';
import HintTooltip from './HintTooltip';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Menu } from '@headlessui/react';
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
  rdfContent?: string;
  isDisabled?: boolean;
  className?: string;
  onValidationComplete?: (result: ValidationResult) => void;
  /**
   * When provided, use this caller-owned runner state instead of the
   * component's internal `useModelRunners()` instance. Lets a parent share
   * one runner selection across multiple sibling components.
   */
  modelRunners?: UseModelRunnersResult;
  /** Hide the inline runner toggle. Use when a parent renders a shared toggle. */
  hideRunnerToggle?: boolean;
  /**
   * The files the package actually contains, as package-relative paths.
   *
   * When given, validation first checks that every file the descriptor names is present and
   * refuses without calling the runner if any is not. The runner is sent the descriptor and
   * nothing else, so it cannot see the package: a descriptor naming `weights.pt` with no such
   * file loaded passed with a green tick and enabled the Upload button, and the contributor
   * learned about it from a reviewer or from a failed test run minutes later.
   *
   * Callers that do not have a file list omit this, and validation behaves exactly as before.
   */
  availableFiles?: string[];
}

const ModelValidator: React.FC<ModelValidatorProps> = ({
  rdfContent,
  isDisabled,
  className = '',
  onValidationComplete,
  modelRunners,
  hideRunnerToggle = false,
  availableFiles,
}) => {
  const { server, isLoggedIn, user } = useHyphaStore();
  const internalRunners = useModelRunners({ skip: !!modelRunners });
  const { kth, denbi, selected, setSelected, activeRunner, hasAny, loading: runnersLoading } = modelRunners ?? internalRunners;
  const [validationResult, setValidationResult] = useState<ValidationResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth < 1024);
    };
    
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  const handleValidate = async () => {
    if (!rdfContent || !server || !user?.email) return;

    setIsLoading(true);
    setIsMenuOpen(false);
    
    try {
      const runner = activeRunner;
      if (!runner) {
        throw new Error('No model-runner service is currently available. Both KTH and deNBI failed to respond.');
      }
      // Parse the RDF content and assert its type
      let rdfDict = yaml.load(rdfContent) as RdfWithUploader | null;
      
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
        setValidationResult(errorResult);
        setIsMenuOpen(true);
        onValidationComplete?.(errorResult);
        setIsLoading(false);
        return; // Stop validation if RDF is invalid
      }

      // The package, before the descriptor. The runner only ever sees the descriptor, so a file
      // it names but the package lacks is invisible to it. Checked here, and the runner is not
      // called at all when something is missing: sending a package known to be incomplete to a
      // service and waiting for its verdict wastes the contributor's time either way.
      if (availableFiles) {
        const missing = missingReferencedFiles(rdfDict, availableFiles);
        if (missing.length > 0) {
          const missingResult = { success: false, details: describeMissingFiles(missing) };
          setValidationResult(missingResult);
          setIsMenuOpen(true);
          onValidationComplete?.(missingResult);
          setIsLoading(false);
          return;
        }
      }

      const result = await runner.validate({rdf_dict: rdfDict, _rkwargs: true}); // Pass the modified dictionary
      console.log("Validation result:", result);
      
      setValidationResult(result);
      setIsMenuOpen(true);
      onValidationComplete?.(result);
    } catch (err) {
      const errorResult = {
        success: false,
        details: err instanceof Error ? err.message : 'Validation failed due to an unknown error'
      };
      setValidationResult(errorResult);
      setIsMenuOpen(true);
      onValidationComplete?.(errorResult);
    } finally {
      setIsLoading(false);
    }
  };

  const renderContent = () => (
    <div className="p-6 relative">
      <button
        onClick={() => setIsMenuOpen(false)}
        className="absolute top-2 right-2 text-gray-400 hover:text-gray-600"
        title="Close validation results"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
      {validationResult && (
        <ReactMarkdown 
          className="prose prose-sm max-w-none"
          remarkPlugins={[remarkGfm]}
        >
          {`# ${validationResult.success ? '✅ Validation Passed' : '❌ Validation Failed'}\n\n## Details\n\n${validationResult.details}`}
        </ReactMarkdown>
      )}
    </div>
  );

  const noRunner = !runnersLoading && !hasAny;
  const buttonDisabled = isDisabled || isLoading || !isLoggedIn || noRunner;

  const buttonLabel = !isLoggedIn
    ? 'Login to Validate'
    : noRunner
      ? 'Runners unavailable'
      : 'Validate';

  return (
    <div className={`relative ${className}`}>
      <div className="flex items-center gap-2">
        <div className="flex h-[40px]">
        <HintTooltip
          hint={noRunner ? 'Both KTH and deNBI model-runner services failed to respond.' : undefined}
          className="h-full"
        >
        <button
          onClick={handleValidate}
          disabled={buttonDisabled}
          className={`inline-flex items-center gap-2 px-4 h-full rounded-l-md font-medium transition-colors
            ${buttonDisabled
              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
              : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-300'
            }`}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <span className="hidden sm:inline">{buttonLabel}</span>
        </button>
        </HintTooltip>

        <Menu as="div" className="relative h-full">
          <Menu.Button
            onClick={() => validationResult && setIsMenuOpen(!isMenuOpen)}
            className={`inline-flex items-center px-2 h-full rounded-r-md font-medium transition-colors border-l border-white/20
              ${buttonDisabled && !validationResult
                ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                : validationResult
                  ? validationResult.success
                    ? 'bg-green-600 text-white hover:bg-green-700'
                    : 'bg-red-600 text-white hover:bg-red-700'
                  : isLoading
                    ? 'bg-gray-200 text-gray-700'
                    : 'bg-gray-200 text-gray-400 cursor-not-allowed'
              }`}
            disabled={buttonDisabled || !validationResult}
          >
            {isLoading ? (
              <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
            ) : validationResult ? (
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} 
                  d={validationResult.success
                    ? "M5 13l4 4L19 7"
                    : "M6 18L18 6M6 6l12 12"} />
              </svg>
            ) : null}
            {validationResult && (
              <svg className="w-5 h-5 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            )}
          </Menu.Button>

          {validationResult && isMenuOpen && (
            isMobile ? (
              <div className="fixed inset-0 bg-black bg-opacity-50 z-[100]">
                <div ref={menuRef} className="fixed inset-4 bg-white rounded-lg overflow-auto">
                  {renderContent()}
                </div>
              </div>
            ) : (
              <Menu.Items
                static
                ref={menuRef}
                className="absolute right-0 mt-2 w-[calc(100vw-2rem)] sm:w-[600px] max-w-[600px] max-h-[80vh] overflow-y-auto origin-top-right bg-white rounded-md shadow-lg ring-1 ring-black ring-opacity-5 focus:outline-none z-[100]"
              >
                {renderContent()}
              </Menu.Items>
            )
          )}
        </Menu>
        </div>
        {isLoggedIn && !hideRunnerToggle && (
          <RunnerSiteToggle
            selected={selected}
            onSelect={setSelected}
            available={{ kth: kth.available, denbi: denbi.available }}
            loading={runnersLoading}
          />
        )}
      </div>
    </div>
  );
};

export default ModelValidator;