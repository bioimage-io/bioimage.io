import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useDropzone } from 'react-dropzone';
import JSZip from 'jszip';
import Editor from '@monaco-editor/react';
import { useHyphaStore } from '../store/hyphaStore';
import { LinearProgress, Dialog as MuiDialog } from '@mui/material';
import yaml from 'js-yaml';
import { Link, useNavigate } from 'react-router-dom';
import ModelValidator from './ModelValidator';
import { flattenFilePaths } from '../utils/fileTree';
import { shortenWords } from '../utils/shortenWords';
import { describeYamlError } from '../utils/yamlError';
import AdvancedOptions from './AdvancedOptions';
import HintTooltip from './HintTooltip';
import { useModelRunnerConnection } from '../hooks/useModelRunnerConnection';
import { HYPHA_SERVER_URL } from '../config/hypha';
import RDFEditor from './RDFEditor';
import { useFillToWindowBottom } from '../hooks/useFillToWindowBottom';
import TermsOfService from './TermsOfService';
import { calculateFileSHA256 } from '../utils/sha256';
import { updateManifestSha256 } from '../utils/sha-handling';
import { BIOIMAGEIO_YAML, RDF_YAML, isRdfFileName, endsWithRdfFileName, findRdfFile } from '../utils/rdfFile';
import { isInternalArtifactFile } from '../utils/internalFiles';
import { buildReviewerPermissions, buildContributorPermissions } from '../utils/roles';
import { deriveDownloadWeights, weightStoredPaths, isWeightStoredPath, storedUploadPath } from '../utils/downloadWeights';
import { logFailure } from '../utils/failureLog';
import { uploadFile } from '../utils/uploadInParts';
import { createUploadLog } from '../utils/uploadLog';
import { keepTrying } from '../utils/serverPatience';
import { waitingMessage, wholePercent } from '../utils/editPageUpload';
import { bytesToSend } from '../utils/packageFile';
import {
  verifyUploadedFiles,
  describeVerificationProblems,
  ExpectedFile,
  StoredFile,
} from '../utils/uploadVerification';

// The local extractWeightFiles helper that used to live here is gone. It was the second of two
// derivations of the same thing: it fed the per-file download_weight argument while
// config.download_weights was derived separately, and a review found the two disagreeing for a
// weight stored in a subdirectory. Both now come from utils/downloadWeights, which also drops a
// remote source rather than writing a key no stored file can match.

interface FileNode {
  name: string;
  path: string;
  content?: string | ArrayBuffer;
  isDirectory: boolean;
  children?: FileNode[];
  edited?: boolean;
  size: number;
  handle?: JSZip.JSZipObject;
  loaded?: boolean;
  file?: File;
}

interface Manifest {
  version?: string;
  [key: string]: any;
}

interface UploadStatus {
  message: string;
  severity: 'info' | 'success' | 'error' | 'warning';
  progress?: number;
}

interface ValidationResult {
  success: boolean;
  details: string;
}

interface TestResult {
  name: string;
  success: boolean;
  details: Array<{
    name: string;
    status: string;
    errors: Array<{
      msg: string;
      loc: string[];
    }>;
    warnings: Array<{
      msg: string;
      loc: string[];
    }>;
  }>;
}

type SupportedTextFiles = '.txt' | '.yml' | '.yaml' | '.json' | '.md' | '.py' | '.js' | '.ts' | '.jsx' | '.tsx' | '.css' | '.html' | '.ijm';
type SupportedImageFiles = '.png' | '.jpg' | '.jpeg' | '.gif';

// Universal binary file detection: detect known text files, treat everything else as binary
const isKnownTextFile = (filename: string): boolean => {
  const textExtensions = [
    // Configuration and data files
    '.txt', '.yml', '.yaml', '.json', '.xml', '.csv', '.tsv',
    // Documentation
    '.md', '.rst', '.tex',
    // Code files
    '.py', '.js', '.ts', '.jsx', '.tsx', '.css', '.html', '.htm',
    '.c', '.cpp', '.h', '.hpp', '.java', '.php', '.rb', '.go', '.rs',
    '.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd',
    // ImageJ macros
    '.ijm',
    // Config files
    '.ini', '.cfg', '.conf', '.toml',
    // Log files
    '.log',
    // SQL files
    '.sql',
    // R files
    '.r', '.R',
    // Jupyter notebooks (JSON format)
    '.ipynb'
  ];
  
  // Return true if it matches a known text extension
  return textExtensions.some(ext => filename.toLowerCase().endsWith(ext));
};

interface UploadProps {
  artifactId?: string;
}

// Add new interface for upload artifact
interface UploadArtifact {
  id: string;
  version: string;
  // Add other properties as needed
}

// Add type definition for manifest
interface RdfManifest {
  type: 'model' | 'application' | 'dataset';
  name: string;
  [key: string]: any;
}

// Add these constants near the top of the file, after the interfaces

// Add helper function to find emoji for a given name and type
const findEmoji = (config: any, type: string, name: string): string => {
  const category = type === 'model' ? 'animal' :
                  type === 'application' ? 'object' :
                  type === 'dataset' ? 'fruit' : null;
  
  if (!category || !config?.id_parts?.[category]) return '🦒'; // Use giraffe emoji if not found
  
  const names = config.id_parts[category];
  const emojis = config.id_parts[`${category}_emoji`];
  const index = names.indexOf(name);
  return index >= 0 ? emojis[index] : '🦒'; // Use giraffe emoji if not found
};

// Add helper to extract noun from generated ID
const extractNounFromId = (id: string): string => {
  // Find the last adjective in the list of hyphen-separated parts
  const parts = id.split('-');
  const adjectives = parts.slice(0, -1).join('-'); // All but last part is adjective
  const noun = parts[parts.length - 1]; // Last part is noun
  return noun;
};

/**
 * The status line shown after a package is read.
 *
 * Reporting "Successfully loaded N files" for a package whose descriptor does not parse was the
 * reported fault: the only other trace was a minified error in the console, and the form then
 * rendered empty with no reason given. The count is still useful, so it is kept and the warning
 * added beside it rather than replacing it.
 */
export const loadedStatus = (
  totalFiles: number,
  nodes: { path: string; name?: string; content?: unknown; isDirectory?: boolean; children?: any[] }[],
): { message: string; severity: 'info' | 'warning' } => {
  const rdf = findRdfFile(nodes);
  const text = typeof rdf?.content === 'string' ? rdf.content : null;
  const plural = totalFiles === 1 ? 'file' : 'files';
  if (!text) {
    return { message: `Loaded ${totalFiles} ${plural}`, severity: 'info' };
  }
  try {
    yaml.load(text);
    return { message: `Successfully loaded ${totalFiles} ${plural}`, severity: 'info' };
  } catch (error) {
    const problem = describeYamlError(error, rdf?.name || BIOIMAGEIO_YAML);
    return {
      message: `Loaded ${totalFiles} ${plural}, but ${problem.summary}`,
      severity: 'warning',
    };
  }
};

const Upload: React.FC<UploadProps> = ({ artifactId }) => {
  const [files, setFiles] = useState<FileNode[]>([]);
  const [promptCopied, setPromptCopied] = useState(false);
  const [selectedFile, setSelectedFile] = useState<FileNode | null>(null);
  const { artifactManager, isLoggedIn, server, user, showError } = useHyphaStore();
  const [uploadStatus, setUploadStatus] = useState<UploadStatus | null>(null);

  // Shared runner connection + Advanced Options. `conn.modelRunners` is the
  // effective (override-aware) runner passed to ModelValidator; the Server URL
  // / Service ID override lives in a shared store so the popover is identical
  // on every page.
  const conn = useModelRunnerConnection();
  const modelRunners = conn.modelRunners;
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [showDragDrop, setShowDragDrop] = useState(!files.length);
  const navigate = useNavigate();
  const [isUploading, setIsUploading] = useState(false);
  const [createdArtifactId, setCreatedArtifactId] = useState<string | null>(null);
  // The draft of a run that did not come to its end. The next run goes on with it. A second one would
  // leave the first behind in the collection.
  const unfinishedDraft = useRef<{ id: string; type: string } | null>(null);

  // Auto-dismiss uploadStatus after 3s once it's a final state (success or
  // error) or a fire-and-forget info without progress. In-flight progress
  // updates (info + numeric progress) stay put so the user still sees the
  // progress bar until it completes.
  useEffect(() => {
    if (!uploadStatus?.message) return;
    if (uploadStatus.severity === 'info' && typeof uploadStatus.progress === 'number') return;
    const t = setTimeout(() => setUploadStatus(null), 3000);
    return () => clearTimeout(t);
  }, [uploadStatus]);

  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [isValidated, setIsValidated] = useState(false);
  const [isUploaded, setIsUploaded] = useState(false);
  const [uploadedArtifact, setUploadedArtifact] = useState<UploadArtifact | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [generatedId, setGeneratedId] = useState<string | null>(null);
  const [generatedEmoji, setGeneratedEmoji] = useState<string | null>(null);
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number } | null>(null);
  const [showingTos, setShowingTos] = useState(false);
  // Set when the post-upload check found something wrong with what arrived. Holding it in state,
  // rather than only in the transient status line, is what keeps the message on screen: the run
  // used to navigate away from it immediately.
  const [verificationProblems, setVerificationProblems] = useState<string | null>(null);
  const [shaDialogState, setShaDialogState] = useState<{
    isOpen: boolean;
    fileName: string;
    resolve: (value: boolean) => void;
  } | null>(null);

  useEffect(() => {
    if (artifactId) {
      loadArtifactFiles();
    }
  }, [artifactId]);

  useEffect(() => {
    if (files.some(f => f.edited)) {
      setIsValidated(false);
      setTestResult(null);
    }
  }, [files]);

  const isTextFile = (filename: string): boolean => {
    const textExtensions: SupportedTextFiles[] = [
      '.txt', '.yml', '.yaml', '.json', '.md', '.py', 
      '.js', '.ts', '.jsx', '.tsx', '.css', '.html',
      '.ijm'
    ];
    return textExtensions.some(ext => filename.toLowerCase().endsWith(ext));
  };

  const isImageFile = (filename: string): boolean => {
    const imageExtensions: SupportedImageFiles[] = ['.png', '.jpg', '.jpeg', '.gif'];
    return imageExtensions.some(ext => filename.toLowerCase().endsWith(ext));
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const getImageDataUrl = async (content: string | ArrayBufferLike, fileName: string): Promise<string> => {
    if (typeof content === 'string') {
      const encoder = new TextEncoder();
      content = encoder.encode(content).buffer;
    }

    const extension = fileName.toLowerCase().split('.').pop() || '';
    const bytes = new Uint8Array(content as ArrayBuffer);
    const binary = bytes.reduce((data, byte) => data + String.fromCharCode(byte), '');
    const base64 = btoa(binary);
    
    const mimeType = `image/${extension === 'jpg' ? 'jpeg' : extension}`;
    return `data:${mimeType};base64,${base64}`;
  };

  const getEditorLanguage = (filename: string): string => {
    const extension = filename.toLowerCase().split('.').pop() || '';
    const languageMap: Record<string, string> = {
      'py': 'python',
      'js': 'javascript',
      'ts': 'typescript',
      'jsx': 'javascript',
      'tsx': 'typescript',
      'css': 'css',
      'html': 'html',
      'json': 'json',
      'yml': 'yaml',
      'yaml': 'yaml',
      'md': 'markdown',
      'txt': 'plaintext',
      'ijm': 'javascript'
    };
    return languageMap[extension] || 'plaintext';
  };

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    // Check if we have a zip file or regular files
    const isZipFile = acceptedFiles.length === 1 && acceptedFiles[0].name.toLowerCase().endsWith('.zip');
    
    // Check if this is a directory upload
    const isDirectoryUpload = acceptedFiles.length > 0 && 
                             acceptedFiles[0].webkitRelativePath && 
                             acceptedFiles[0].webkitRelativePath.includes('/');
    
    console.log('Files dropped:', acceptedFiles.length, 'isZipFile:', isZipFile, 'isDirectoryUpload:', isDirectoryUpload);
    
    if (isZipFile) {
      await processZipFile(acceptedFiles[0]);
    } else {
      await processFilesAndFolders(acceptedFiles);
    }
  }, []);

  // Process a zip file (existing functionality)
  const processZipFile = async (zipFile: File) => {
    setUploadStatus({
      message: 'Processing zip file...',
      severity: 'info',
      progress: 0
    });
    
    const zip = new JSZip();
    
    try {
      await new Promise(resolve => setTimeout(resolve, 100));
      
      const loadedZip = await zip.loadAsync(zipFile);
      const fileNodes: FileNode[] = [];

      const totalFiles = Object.keys(loadedZip.files).length;
      let processedFiles = 0;

      setUploadStatus({
        message: 'Reading zip contents...',
        severity: 'info',
        progress: 5
      });

      for (const [path, file] of Object.entries(loadedZip.files)) {
        if (!file.dir) {
          const pathParts = path.split('/');
          const fileName = pathParts[pathParts.length - 1];
          
          const fileNode: FileNode = {
            name: fileName,
            path: path,
            isDirectory: false,
            size: (file as any)._data ? (file as any)._data.uncompressedSize : 0,
            handle: file
          };

          // Only load manifest content immediately
          if (isRdfFileName(fileName)) {
            const content = await file.async('string');
            fileNode.content = content;
            fileNode.loaded = true;
          }

          fileNodes.push(fileNode);

          processedFiles++;
          setUploadStatus({
            message: `Processing files... (${processedFiles}/${totalFiles})`,
            severity: 'info',
            progress: 5 + ((processedFiles / totalFiles) * 95)
          });
        }
      }

      setFiles(fileNodes);
      unfinishedDraft.current = null;
      setShowDragDrop(false);
      {
        const status = loadedStatus(totalFiles, fileNodes);
        setUploadStatus({
          message: status.message,
          severity: status.severity,
          progress: 100
        });
      }
      
      const rdfFile = findRdfFile(fileNodes);
      if (rdfFile) {
        handleFileSelect(rdfFile);
      }

    } catch (error) {
      console.error('Error reading zip file:', error);
      setUploadStatus({
        message: 'Error reading zip file',
        severity: 'error'
      });
    }
  };

  // Process files and folders (new functionality)
  const processFilesAndFolders = async (acceptedFiles: File[]) => {
    setUploadStatus({
      message: 'Processing files...',
      severity: 'info',
      progress: 0
    });

    try {
      const fileNodes: FileNode[] = [];
      const totalFiles = acceptedFiles.length;
      
      // Check if this is a directory upload by examining webkitRelativePath
      const isDirectoryUpload = acceptedFiles.length > 0 && 
                               acceptedFiles[0].webkitRelativePath && 
                               acceptedFiles[0].webkitRelativePath.includes('/');
      
      // Log directory upload detection
      if (isDirectoryUpload) {
        console.log('Directory upload detected:', {
          firstFilePath: acceptedFiles[0].webkitRelativePath,
          totalFiles: acceptedFiles.length
        });
      }
      
      // Sort files to prioritize manifest files (bioimageio.yaml first, then rdf.yaml)
      const sortedFiles = [...acceptedFiles].sort((a, b) => {
        if (a.name === BIOIMAGEIO_YAML) return -1;
        if (b.name === BIOIMAGEIO_YAML) return 1;
        if (a.name === RDF_YAML) return -1;
        if (b.name === RDF_YAML) return 1;
        return 0;
      });

      for (let i = 0; i < sortedFiles.length; i++) {
        const file = sortedFiles[i];
        
        // Get the relative path, handling both directory uploads and individual files
        let relativePath = '';
        
        if (isDirectoryUpload && file.webkitRelativePath) {
          // For directory uploads, use the full webkitRelativePath
          relativePath = file.webkitRelativePath;
        } else {
          // For individual files, just use the filename
          relativePath = file.name;
        }
        
        const pathParts = relativePath.split('/');
        const fileName = pathParts[pathParts.length - 1];
        
        const fileNode: FileNode = {
          name: fileName,
          path: relativePath,
          isDirectory: false,
          size: file.size,
          file: file, // Store the actual File object instead of JSZip handle
          loaded: false
        };

        // Only load manifest content immediately
        if (isRdfFileName(fileName)) {
          const content = await readFileContent(file);
          fileNode.content = content;
          fileNode.loaded = true;
        }

        fileNodes.push(fileNode);

        setUploadStatus({
          message: `Processing files... (${i + 1}/${totalFiles})`,
          severity: 'info',
          progress: ((i + 1) / totalFiles) * 100
        });
      }

      setFiles(fileNodes);
      unfinishedDraft.current = null;
      setShowDragDrop(false);
      {
        const status = loadedStatus(totalFiles, fileNodes);
        setUploadStatus({
          message: status.message,
          severity: status.severity,
          progress: 100
        });
      }
      
      const rdfFile = findRdfFile(fileNodes);
      if (rdfFile) {
        handleFileSelect(rdfFile);
      } else {
        setUploadStatus({
          message: 'Warning: No bioimageio.yaml (or rdf.yaml) file found. This is required for BioImage.IO models.',
          severity: 'error'
        });
      }
    } catch (error) {
      logFailure(error, { operation: 'upload', step: 'process-files' });
      setUploadStatus({
        message: 'Error processing files',
        severity: 'error'
      });
    }
  };

  // Helper function to read file content
  const readFileContent = (file: File): Promise<string | ArrayBuffer> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result) {
          resolve(reader.result);
        } else {
          reject(new Error('Failed to read file'));
        }
      };
      reader.onerror = () => {
        reject(reader.error);
      };
      
      if (!isKnownTextFile(file.name)) {
        reader.readAsArrayBuffer(file);
      } else {
        reader.readAsText(file);
      }
    });
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({ 
    onDrop,
    // Accept all files and directories
    noClick: false,
    noKeyboard: false,
    noDrag: false,
    multiple: true,
    // Support directory upload
    useFsAccessApi: false, // Set to false for broader browser compatibility
    // Accept all file types
    accept: {
      '*': ['.*'], // Accept all file types
    }
  });

  // Custom input props to enable directory upload
  const customInputProps = {
    ...getInputProps(),
    webkitdirectory: "true",
    directory: "true",
    mozdirectory: "true",
    multiple: true
  };

  // Regular file input props (without directory selection)
  const fileInputProps = {
    ...getInputProps(),
    webkitdirectory: undefined,
    directory: undefined,
    mozdirectory: undefined
  };

  // The code editors fill what is left under the toolbar, so their last line stays in the window.
  const statusBarRef = React.useRef<HTMLDivElement>(null);
  const draftBarRef = React.useRef<HTMLDivElement>(null);
  const { ref: contentAreaRef, height: contentAreaHeight } =
    useFillToWindowBottom<HTMLDivElement>(statusBarRef, draftBarRef);

  // Create refs for the file and folder inputs
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const folderInputRef = React.useRef<HTMLInputElement>(null);

  // Function to trigger file input click
  const handleFileButtonClick = () => {
    if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  // Function to trigger folder input click
  const handleFolderButtonClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (folderInputRef.current) {
      folderInputRef.current.click();
    }
  };

  // Function to trigger zip file input click
  const handleZipButtonClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (fileInputRef.current) {
      // Temporarily set accept attribute to only allow zip files
      fileInputRef.current.accept = '.zip';
      fileInputRef.current.click();
      // Reset accept attribute after click
      setTimeout(() => {
        if (fileInputRef.current) {
          fileInputRef.current.accept = '';
        }
      }, 100);
    }
  };

  const loadFileContent = async (file: FileNode) => {
    if (file.loaded) return file.content;

    try {
      if (file.handle) {
        // Handle JSZip file
        const isBinary = !isKnownTextFile(file.name);
        const content = await file.handle.async(isBinary ? 'arraybuffer' : 'string');
        
        setFiles(prevFiles => prevFiles.map(f => 
          f.path === file.path 
            ? { ...f, content, loaded: true }
            : f
        ));

        return content;
      } else if (file.file) {
        // Handle regular File object
        const content = await readFileContent(file.file);
        
        setFiles(prevFiles => prevFiles.map(f => 
          f.path === file.path 
            ? { ...f, content, loaded: true }
            : f
        ));

        return content;
      }
      
      return null;
    } catch (error) {
      console.error('Error loading file content:', error);
      throw error;
    }
  };

  /**
   * The text of the open file as it is now, with every edit. `selectedFile` is the file as it was
   * opened, and an editor that is shown again after the terms would start from that old text.
   */
  const openText = (): string => {
    const now = files.find((f) => f.path === selectedFile?.path)?.content ?? selectedFile?.content;
    return typeof now === 'string' ? now : '';
  };

  const handleFileSelect = async (file: FileNode) => {
    setImageUrl(null);
    setSelectedFile(null);
    setImageDimensions(null); // Reset image dimensions when selecting a new file

    if (isTextFile(file.name) || isImageFile(file.name)) {
      if (file.loaded && file.content) {
        if (isImageFile(file.name)) {
          const url = await getImageDataUrl(file.content, file.name);
          setImageUrl(url);
        }
        setSelectedFile(file);
      } else {
        try {
          setUploadStatus({
            message: `Loading ${file.name}...`,
            severity: 'info'
          });

          const content = await loadFileContent(file);
          if (!content) return;
          
          const updatedFile = { ...file, content, loaded: true };
          
          if (isImageFile(file.name)) {
            const url = await getImageDataUrl(content, file.name);
            setImageUrl(url);
          }

          setSelectedFile(updatedFile);
          setUploadStatus(null);
        } catch (error) {
          setUploadStatus({
            message: `Error loading ${file.name}`,
            severity: 'error'
          });
        }
      }
    } else {
      setSelectedFile(file);
    }
  };

  const handleEditorChange = (value: string | undefined, file: FileNode) => {
    if (value === undefined || !file) return;
    
    // Only mark as edited if content actually changed. Compared with the file as it is now: `file` is
    // the one that was opened, and typing back to that text has to be kept as well.
    setFiles(prevFiles => prevFiles.map(f =>
      f.path === file.path && f.content !== value
        ? { ...f, content: value, edited: true }
        : f
    ));
  };

  const handleValidationComplete = (result: ValidationResult) => {
    setIsValidated(result.success);
    setUploadStatus({
      message: result.success ? 'Validation successful!' : 'Validation failed',
      severity: result.success ? 'success' : 'error',
      ...(uploadStatus?.progress !== undefined && { progress: uploadStatus.progress })
    });
    if (result.success && !uploadedArtifact && artifactId) {
      setUploadedArtifact({
        id: artifactId,
        version: 'stage'
      });
    }
  };

  const handleShaDialogClose = (result: boolean) => {
    if (shaDialogState && shaDialogState.resolve) {
      shaDialogState.resolve(result);
    }
    setShaDialogState(null);
  };

  const promptShaUpdate = (fileName: string): Promise<boolean> => {
    return new Promise((resolve) => {
      setShaDialogState({
        isOpen: true,
        fileName,
        resolve
      });
    });
  };

  const renderShaDialog = () => (
    <MuiDialog 
      open={!!shaDialogState?.isOpen} 
      onClose={() => handleShaDialogClose(false)} // Treat closing as "No"
      maxWidth="sm"
      fullWidth
    >
      <div className="p-6">
        <h3 className="text-lg font-medium text-gray-900 mb-4">
          Update RDF Reference?
        </h3>
        <div className="space-y-4">
          <p className="text-sm text-gray-500">
            The file content for <span className="font-semibold text-gray-700">{shaDialogState?.fileName}</span> has changed since it was last referenced in <code className="bg-gray-100 px-1 py-0.5 rounded text-xs">{getRdfFile()?.name ?? BIOIMAGEIO_YAML}</code>.
          </p>
          <p className="text-sm text-gray-500">
            Do you want to update the reference (SHA256) in <code className="bg-gray-100 px-1 py-0.5 rounded text-xs">{getRdfFile()?.name ?? BIOIMAGEIO_YAML}</code>?
          </p>
        </div>
        <div className="mt-6 flex gap-3 justify-end">
          <button
            onClick={() => handleShaDialogClose(false)}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
          >
            Abort Upload
          </button>
          <button
            onClick={() => handleShaDialogClose(true)}
            className="px-4 py-2 text-sm font-medium text-white border border-transparent rounded-md focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 bg-blue-600 hover:bg-blue-700"
          >
            Update & Continue
          </button>
        </div>
      </div>
    </MuiDialog>
  );

  const handleUpload = async () => {
    if (isUploading) return;
    
    if (!artifactManager || !user?.email) {
      setUploadStatus({
        message: 'Please login first',
        severity: 'error'
      });
      return;
    }

    try {
      setIsUploading(true);
      // The report of an earlier run would cover the terms.
      setVerificationProblems(null);
      setShowingTos(true);
      setUploadStatus({
        message: 'Please review and agree to our Terms of Service to continue',
        severity: 'info'
      });
      return; // Stop here and wait for user agreement
    } catch (error) {
      logFailure(error, { operation: 'upload', step: 'submit' });
      setUploadStatus({
        message: error instanceof Error ? error.message : 'Unknown error occurred',
        severity: 'error'
      });
      setIsUploading(false);
    }
  };

  const handleAgreeAndUpload = async () => {
    // Closing or reloading the tab cuts the upload off, so the browser asks first.
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    const showPause = (name: string, percent: number, progress: number, waitMs: number) =>
      setUploadStatus({
        message: waitingMessage(name, percent, waitMs, navigator.onLine),
        // Any other status is cleared after three seconds.
        severity: 'info',
        progress,
      });
    try {
      // Hide the ToS page immediately after agreement
      setShowingTos(false);
      
      setUploadStatus({
        message: 'Reading manifest file...',
        severity: 'info'
      });

      const rdfFile = findRdfFile(files);
      if (!rdfFile) {
        throw new Error('No bioimageio.yaml or rdf.yaml file found in the upload');
      }

      let manifest: RdfManifest;
      let weightFilePaths: string[] = [];
      const skippedFiles = new Set<string>();
      // Of the bytes that will be sent. The upload below uses them again.
      const shaByPath = new Map<string, string>();
      const sizeByPath = new Map<string, number>();
      
      try {
        // Ensure rdf.yaml content is loaded
        let rdfContent: string;
        if (!rdfFile.loaded || !rdfFile.content) {
          // Load content if not already loaded
          if (rdfFile.handle) {
            // From zip file
            rdfContent = await rdfFile.handle.async('string');
          } else if (rdfFile.file) {
            // From regular file
            rdfContent = await readFileContent(rdfFile.file) as string;
          } else {
            throw new Error('Cannot load manifest content');
          }
        } else {
          rdfContent = typeof rdfFile.content === 'string' 
            ? rdfFile.content
            : new TextDecoder().decode(rdfFile.content);
        }
        
        manifest = yaml.load(rdfContent) as RdfManifest;

        // Calculate SHAs for all files to update manifest before upload
        setUploadStatus({
          message: 'Calculating file checksums...',
          severity: 'info'
        });
        
        const fileShaMap: Record<string, string> = {};
        
        for (const file of files) {
           if (endsWithRdfFileName(file.path)) continue;
           
           try {
             const body = await bytesToSend(file);
             sizeByPath.set(file.path, body.size);
             const sha = await calculateFileSHA256(body, body.size > 10 * 1024 * 1024
               ? wholePercent((percent) => setUploadStatus({
                   message: `Calculating checksum for ${file.name}... ${percent}%`,
                   severity: 'info',
                   progress: percent
                 }))
               : undefined);
             shaByPath.set(file.path, sha);

             // Determine the key used in the manifest (which corresponds to upload path)
             fileShaMap[file.path.includes('/') ? file.name : file.path] = sha;
           } catch (e) {
             console.error(`Error calculating SHA for ${file.name}`, e);
           }
        }
        
        // Check for SHA mismatches and prompt user
        const { updated: needsUpdate, updatedPaths } = updateManifestSha256(manifest, fileShaMap, true);
        
        if (needsUpdate) {
            // Prompt for each file that needs update
            for (const path of updatedPaths) {
                // Find the filename from path (might be nested or just filename)
                const fileName = path.split('/').pop() || path;
                
                const confirmed = await promptShaUpdate(fileName);
                
                if (!confirmed) {
                    console.log(`User declined to update SHA for ${fileName}. Skipping upload of this file.`);
                    skippedFiles.add(path);
                    // Also remove it from fileShaMap so updateManifestSha256 doesn't update it later
                    delete fileShaMap[path];
                    // Also try removing by filename if path might be different key
                    if (path.includes('/')) {
                        delete fileShaMap[path.split('/').pop()!];
                    }
                }
            }
            
            // If we get here, user processed all prompts. Now apply approved updates.
            // Note: fileShaMap has been modified to remove skipped files, so only approved ones are updated.
            const { count } = updateManifestSha256(manifest, fileShaMap, false);
            console.log(`Updated ${count} SHA references in ${rdfFile.name}`);
        }

        // THE WEIGHT FILES, AS THIS PAGE WILL STORE THEM, and from the same derivation that
        // produces config.download_weights. There used to be two: `extractWeightFiles` fed the
        // per-file download_weight argument while the config came from the descriptor's own
        // sources, and a review showed the two disagreeing for a nested weight. Hypha merges the
        // per-file weights into the config at commit, so the loose one wins whatever the config
        // said at creation.
        weightFilePaths = manifest.type === 'model' ? weightStoredPaths(manifest) : [];

        // Set uploader email automatically
        manifest.uploader = {
          ...manifest.uploader,
          email: user.email
        };

        // Update the manifest content
        const updatedContent = yaml.dump(manifest);

        // Update the file in the files array
        const updatedFiles = files.map(file =>
          endsWithRdfFileName(file.path)
            ? { ...file, content: updatedContent }
            : file
        );
        setFiles(updatedFiles);

      } catch (error) {
        console.error('Error parsing manifest:', error);
        throw new Error('Invalid manifest format');
      }

      // Set alias pattern based on manifest type
      let aliasPattern: string;
      switch (manifest.type) {
        case 'model':
          aliasPattern = '{animal_adjective}-{animal}';
          break;
        case 'application':
          aliasPattern = '{object_adjective}-{object}';
          break;
        case 'dataset':
          aliasPattern = '{fruit_adjective}-{fruit}';
          break;
        default:
          aliasPattern = '{object_adjective}-{object}';
      }

      // Read the collection up front: we need it both to grant reviewers on the
      // new model and to resolve the model's emoji below.
      const collection = await keepTrying<any>(() => artifactManager.read({
        artifact_id: 'bioimage-io/bioimage.io',
        _rkwargs: true
      }));

      // Grant the collection's reviewers write access on the model from creation.
      // Hypha enforces permissions from the committed base config, and `create`
      // writes config straight to base config while the model stays staged and
      // versionless (no commit, not published). So reviewers can act on the model
      // at every review stage, not just after it is published. `create` grants the
      // uploader `*` automatically, so we only add the reviewers here.
      const reviewerPermissions = buildReviewerPermissions(
        collection?.config as { permissions?: Record<string, string> } | undefined,
        undefined,
      );

      // Also grant the manifest's own authors/maintainers (matched by email)
      // write access from creation, same rw+ level as reviewers.
      const contributorPermissions = buildContributorPermissions(
        manifest,
        reviewerPermissions,
        undefined,
      );

      const downloadWeights = deriveDownloadWeights(manifest);

      // Create new artifact with type-specific alias pattern. Not tried again when the connection drops:
      // the draft may exist by then, and nobody would know its name.
      const artifact = unfinishedDraft.current?.type === manifest.type
        ? unfinishedDraft.current
        : await artifactManager.create({
            parent_id: "bioimage-io/bioimage.io",
            alias: aliasPattern,
            type: manifest.type,
            manifest: manifest,
            config: {
              publish_to: "sandbox_zenodo",
              permissions: contributorPermissions.permissions,
              contributor_permission_keys: contributorPermissions.contributorKeys,
              // Downloads are counted per entry in `download_weights`, so a model created
              // without one has its weight downloads go uncounted for good: nothing later in
              // the flow adds it, and 22 of 185 models in the collection are in that state.
              // Only weight files and the whole-model zip get an entry; see the util for why
              // the zip key is spelled with hyphens.
              ...(Object.keys(downloadWeights).length > 0 ? { download_weights: downloadWeights } : {}),
            },
            stage: true,
            _rkwargs: true,
            overwrite: true,
          });
      unfinishedDraft.current = { id: artifact.id, type: manifest.type };

      // Extract the ID part from the full artifact ID
      const fullId = artifact.id;
      const shortId = fullId.split('/').pop() || '';
      setGeneratedId(shortId);
      setCreatedArtifactId(fullId);

      // Find the emoji for the generated id
      const noun = extractNounFromId(shortId);
      const emoji = findEmoji(collection.config, manifest.type, noun);
      setGeneratedEmoji(emoji);

      // Update the manifest with the id and emoji, preserving other fields.
      // A freshly uploaded model starts as `draft` (not yet submitted for
      // review); "Submit for Review" moves it to `in-review`.
      const updatedManifest = {
        ...manifest,
        id: shortId,
        id_emoji: emoji,
        status: 'draft',
        // If there's an existing config, preserve other config fields
        config: manifest.config ? {
          ...manifest.config,
          // Remove bioimageio section if it exists
          ...(manifest.config.bioimageio && {
            ...manifest.config,
            bioimageio: undefined
          })
        } : undefined
      };

      // Clean up undefined values
      if (updatedManifest.config === undefined) {
        delete updatedManifest.config;
      }

      // Update the manifest content in the files array and mark it as edited
      const updatedFiles = files.map(file => {
        if (endsWithRdfFileName(file.path)) {
          // `status` is an app-level review field that lives only in the Hypha
          // manifest. The packaged RDF follows the closed bioimageio.spec schema,
          // which rejects unknown top-level fields ("Extra inputs are not
          // permitted"), so strip it from the serialized file (not the manifest).
          const { status: _status, ...rdfManifest } = updatedManifest;
          const updatedContent = yaml.dump(rdfManifest, {
            // Ensure consistent formatting
            indent: 2,
            lineWidth: -1, // Don't wrap long lines
            noRefs: true, // Don't use aliases
          });
          return {
            ...file,
            content: updatedContent,
            edited: true
          };
        }
        return file;
      });
      setFiles(updatedFiles);

      // Find the updated manifest file
      const updatedRdfFile = findRdfFile(updatedFiles);
      if (!updatedRdfFile) {
        throw new Error('Failed to update manifest');
      }

      // Upload the updated rdf.yaml first
      setUploadStatus({
        message: 'Uploading updated manifest...',
        severity: 'info',
        progress: 0
      });

      // Always upload the manifest as bioimageio.yaml regardless of original filename/path.
      // This normalizes legacy rdf.yaml uploads and strips directory prefixes.
      const rdfUploadPath = BIOIMAGEIO_YAML;
      if (updatedRdfFile.path !== rdfUploadPath) {
        console.log(`Normalizing manifest upload path from "${updatedRdfFile.path}" to "${rdfUploadPath}"`);
      }


      // The checksum of every file, for the manifest at the end.
      const fileSha256Map: { [key: string]: string } = {};
      // What was sent, compared with what the server holds once everything is up.
      const uploadedThisRun: ExpectedFile[] = [];

      const rdfBody = await bytesToSend(updatedRdfFile);
      fileSha256Map[rdfUploadPath] = await calculateFileSHA256(rdfBody);
      await uploadFile({
        artifactManager,
        putConfig: { artifact_id: artifact.id, file_path: rdfUploadPath, _rkwargs: true },
        body: rdfBody,
        log: createUploadLog(rdfUploadPath),
        onFailure: (failure) => {
          if (failure.willRetry) showPause(rdfUploadPath, 0, 0, failure.delayMs);
        },
        onWait: (waitMs) => showPause(rdfUploadPath, 0, 0, waitMs),
      });
      uploadedThisRun.push({ path: rdfUploadPath, size: rdfBody.size });

      // Update the artifact with the updated manifest
      await keepTrying(() => artifactManager.edit({
        artifact_id: fullId,
        manifest: updatedManifest,
        stage: true,
        _rkwargs: true
      }));

      // Upload remaining files (manifest already uploaded above). Skip internal
      // platform files (e.g. comments.json) in case the user's package already
      // contains one — the review comment thread must not be overwritten.
      const remainingFiles = updatedFiles.filter(
        file => !endsWithRdfFileName(file.path) && !isInternalArtifactFile(file.name)
      );
      // One bar over the whole package, by bytes. By number of files it stood still for as long as
      // the weights took.
      const allBytes = remainingFiles.reduce((sum, f) => sum + (sizeByPath.get(f.path) ?? 0), 0) || 1;
      let bytesDone = 0;
      for (let index = 0; index < remainingFiles.length; index++) {
        const file = remainingFiles[index];

        // Normalize file path for checking against skipped files
        const normalizedPath = file.path.startsWith('./') ? file.path.substring(2) : file.path;

        if (skippedFiles.has(normalizedPath) || skippedFiles.has(file.name)) {
            console.log(`Skipping upload of ${file.path} (user declined SHA update)`);
            continue;
        }

        const log = createUploadLog(file.name);
        try {
          const body = await bytesToSend(file);
          const packageProgress = (percent: number) =>
            Math.min(100, ((bytesDone + (body.size * percent) / 100) / allBytes) * 100);
          let shownPercent = 0;
          const showProgress = wholePercent((percent) => {
            shownPercent = percent;
            setUploadStatus({
              message: `Uploading ${file.name}, file ${index + 1} of ${remainingFiles.length} (${percent}%)`,
              severity: 'info',
              progress: packageProgress(percent),
            });
          });
          showProgress(0);
          const fileSha256 = shaByPath.get(file.path);

          // The path this file is stored under. A directory upload is flattened to the file's
          // own name, which is what `storedUploadPath` encodes, shared with the derivation of
          // config.download_weights so a key cannot be written that no stored file can match.
          const uploadPath = storedUploadPath(file.path, file.name);
          if (uploadPath !== file.path) {
            console.log(`Directory upload detected: Changed path from "${file.path}" to "${uploadPath}"`);
          }

          // EXACTLY the weight files, by stored path. One rule for the config key and for this
          // argument, because Hypha merges this into config.download_weights at commit.
          const isWeightFile = isWeightStoredPath(weightFilePaths, uploadPath);
          
          // Store SHA256 in the map using the actual upload path
          if (fileSha256) {
            fileSha256Map[uploadPath] = fileSha256;
          }
          
          const putConfig: {
            artifact_id: any;
            file_path: string;
            download_weight?: number;
            _rkwargs: boolean;
          } = {
            artifact_id: artifact.id,
            file_path: uploadPath, // Use the modified path without folder name
            _rkwargs: true,
          }
          if (isWeightFile) {
            putConfig.download_weight = 1;
          }

          log.info(`file ${index + 1} of ${remainingFiles.length}, ${body.size} bytes, stored as ${uploadPath}, sha256 ${fileSha256 ?? 'unknown'}`
            + `${file.edited ? ', edited on the page' : ''}${isWeightFile ? ', weights' : ''}`);
          const pause = (waitMs: number) => showPause(file.name, shownPercent, packageProgress(shownPercent), waitMs);
          await uploadFile({
            artifactManager,
            putConfig,
            body,
            log,
            onProgress: showProgress,
            onFailure: (failure) => {
              if (failure.willRetry) pause(failure.delayMs);
            },
            onWait: pause,
          });
          log.succeeded(`${body.size} bytes sent`);
          uploadedThisRun.push({ path: uploadPath, size: body.size });
          bytesDone += body.size;

          // Clear content from memory after successful upload. Not an edited text, which is nowhere else.
          setFiles(prevFiles => prevFiles.map(f => 
            f.path === file.path && !f.edited
              ? { ...f, content: undefined, loaded: false }
              : f
          ));

        } catch (error) {
          log.failed(error);
          throw new Error(`Failed to upload ${file.name}: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
      }

      // Compare what arrived with what was sent, before the run is called done. An upload that was cut
      // off is silent: the request ends with 200 and the server holds the first part of the file. A
      // difference is a warning, because the files are up and the edit page is where one is replaced.
      let problemsFound = false;
      if (uploadedThisRun.length > 0) {
        setUploadStatus({
          message: 'Checking the size of each uploaded file...',
          severity: 'info',
          progress: 100,
        });
        try {
          const listing = await keepTrying(() => artifactManager.list_files({
            artifact_id: artifact.id,
            version: 'stage',
            _rkwargs: true,
          }));
          // The listing is one directory deep. A file uploaded into a subdirectory is not in it,
          // and would be reported as missing, so only the top-level ones are checked rather than
          // claiming a verdict about files nobody listed.
          const storedNames = new Set(
            (listing as StoredFile[]).map((entry) => entry.name),
          );
          const checkable = uploadedThisRun.filter(
            (file) => !file.path.includes('/') || storedNames.has(file.path),
          );
          const result = verifyUploadedFiles(checkable, listing as StoredFile[]);
          const allProblems = describeVerificationProblems(result);

          if (allProblems) {
            console.warn('Upload verification found problems:', result.problems);
            setUploadStatus({ message: allProblems, severity: 'warning', progress: 100 });
            setVerificationProblems(allProblems);
            // Read below instead of the state, which this run cannot see until it re renders.
            problemsFound = true;
          }
        } catch (error) {
          // A listing that cannot be read is not evidence of a bad upload, and must not be
          // reported as one.
          console.warn('Could not verify the uploaded files:', error);
        }
      }

      // Update manifest with all file SHA256 values
      if (Object.keys(fileSha256Map).length > 0) {
        await keepTrying(() => artifactManager.edit({
          artifact_id: artifact.id,
          manifest: {
            ...updatedManifest,
            file_sha256: fileSha256Map
          },
          stage: true,
          _rkwargs: true
        }));
      }

      // Redirect only when there is nothing to report. When there is, the page keeps the message
      // on screen with a button that goes to the same place, so the contributor chooses to move on
      // rather than being moved on past a warning they never saw.
      if (!problemsFound) {
        navigate(`/edit/${encodeURIComponent(artifact.id)}/stage`);
      } else {
        // The run is over, and it is over here. Without this the Upload button stays disabled
        // reading "Uploading..." for ever, which says the upload is still going while the page
        // is telling the contributor it finished badly.
        setIsUploading(false);
      }

    } catch (error) {
      logFailure(error, { operation: 'upload', step: 'submit' });
      // It stays on this page, where the files and the edits are. Only here can they be sent again.
      const next = unfinishedDraft.current
        ? 'Your files and edits are still here. Validate and upload again to go on with the same draft.'
        : undefined;
      setUploadStatus({
        message: `Upload failed: ${error instanceof Error ? error.message : 'Unknown error occurred'}`,
        severity: 'error'
      });
      setIsUploading(false);
      showError('Upload failed', error, next);
    } finally {
      window.removeEventListener('beforeunload', warnBeforeLeaving);
    }
  };

  const getStatusColor = (severity: 'info' | 'success' | 'error' | 'warning') => {
    switch (severity) {
      case 'info':
        return 'text-blue-600';
      case 'success':
        return 'text-green-600';
      case 'error':
        return 'text-red-600';
      case 'warning':
        return 'text-yellow-700';
      default:
        return 'text-gray-500';
    }
  };

  const loadArtifactFiles = async () => {
    if (!artifactManager || !artifactId) return;
    
    try {
      const fileList = await artifactManager.list_files({
        artifact_id: artifactId,
        _rkwargs: true
      });

      // Convert the file list to FileNode format
      const nodes: FileNode[] = await Promise.all(fileList.map(async (fileInfo: any) => {
        // Use a more explicit type assertion
        const file = fileInfo as { type: string; name: string };
        
        if (file.type === 'file') {
          return {
            name: file.name,
            path: file.name,
            isDirectory: false,
            size: 0,
            loaded: false
          };
        }
        return {
          name: file.name,
          path: file.name,
          isDirectory: true,
          size: 0,
          children: []
        };
      }));

      setFiles(nodes);
      setShowDragDrop(false);

      // Select manifest file by default if it exists
      const rdfFile = findRdfFile(nodes);
      if (rdfFile) {
        handleFileSelect(rdfFile);
      }
    } catch (error) {
      console.error('Error loading artifact files:', error);
    }
  };

  const getFirstErrorLine = (details: string) => {
    return details.split('\n')[0];
  };

  // Find the manifest file from the files array (prefers bioimageio.yaml over rdf.yaml)
  const getRdfFile = () => findRdfFile(files);

  // Add this function before renderFileContent
  const checkImageDimensions = (url: string, fileName: string) => {
    const img = new Image();
    img.onload = () => {
      setImageDimensions({ width: img.width, height: img.height });
    };
    img.src = url;
  };

  return (
    <div className="flex flex-col">
      {/* Add back button when viewing existing artifact */}
      {files.length > 0 && (<>
        {/* Add toggle sidebar button - only show when files are loaded */}
        <button
          onClick={() => setIsSidebarOpen(!isSidebarOpen)}
          className="lg:hidden p-2 rounded-md text-gray-500 hover:bg-gray-100"
          aria-label="Toggle sidebar"
        >
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            {isSidebarOpen ? (
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            ) : (
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            )}
          </svg>
        </button>
        </>
    )}
      {/* Show title section only when no files are loaded */}
      {showDragDrop && (
        <div className="bg-white border-b border-gray-200">
          <div className="p-6 text-center">
            <h1 className="text-2xl font-semibold text-gray-900">
              Contributing to the BioImage Model Zoo
            </h1>
            <p className="mt-1 text-sm text-gray-500">
              Upload and share your AI models with the bioimage analysis community
            </p>
          </div>
          {/* AI-assisted upload banner */}
          <div className="mx-6 mb-6 flex justify-center">
            <div className="w-full max-w-2xl rounded-lg border border-blue-200 bg-blue-50 p-4 space-y-2">
              <p className="text-sm font-semibold text-blue-900">Submit your model with an AI agent</p>
              <p className="text-sm text-blue-800">
                We provide a ready-to-use skill that guides any AI coding agent through packaging,
                validation, and submission, with no manual YAML required. Works with{' '}
                <strong>Claude Code</strong>, <strong>Gemini CLI</strong>,{' '}
                <strong>GitHub Copilot</strong>, <strong>OpenAI Codex</strong>, and other agents
                with web access.
              </p>
              <p className="text-xs text-blue-700">Copy the prompt below and paste it into your agent to get started:</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded bg-white border border-blue-200 px-3 py-2 text-xs font-mono text-gray-700 break-all">
                  Read https://bioimage.io/skills/bioimageio-models/SKILL.md and help me submit my model to the BioImage Model Zoo.
                </code>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText('Read https://bioimage.io/skills/bioimageio-models/SKILL.md and help me submit my model to the BioImage Model Zoo.');
                    setPromptCopied(true);
                    setTimeout(() => setPromptCopied(false), 2000);
                  }}
                  className="shrink-0 rounded px-3 py-1.5 text-xs font-medium text-white transition-colors bg-blue-600 hover:bg-blue-700"
                >
                  {promptCopied ? '✓ Copied' : 'Copy'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        {files.length > 0 && (
          <div className={`${
            isSidebarOpen ? 'translate-x-0' : '-translate-x-full'
          } lg:translate-x-0 w-80 bg-gray-50 border-r border-gray-200 flex flex-col 
          fixed lg:relative inset-y-0 
          transition-transform duration-300 ease-in-out 
          h-screen lg:h-[calc(100vh-64px)] z-40
          overflow-hidden`}>
            <div className="p-4 border-b border-gray-200 flex flex-col gap-2">
              {generatedId ? (
                <>
                  <div className="flex items-center justify-between">
                    <h2 className="text-lg font-medium text-gray-900">
                      {findRdfFile(files)?.content &&
                        (yaml.load(findRdfFile(files)?.content as string) as RdfManifest)?.name || 'Untitled'}
                    </h2>
                    <span className="text-xs bg-blue-100 text-blue-800 px-2 py-1 rounded-full">
                      stage
                    </span>
                  </div>
                  <div className="text-xs text-gray-500 font-mono flex items-center gap-1">
                    {generatedEmoji && (
                      <span 
                        role="img" 
                        aria-label="model emoji"
                        className="w-5 h-5 flex items-center justify-center bg-gray-100 rounded-full text-sm"
                      >
                        {generatedEmoji}
                      </span>
                    )}
                    ID: 
                    <span className="bg-gray-100 px-2 py-0.5 rounded">
                      {generatedId}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <h2 className="text-lg font-semibold text-gray-900">
                    Contributing to the Zoo
                  </h2>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-gray-600 font-medium">Package Contents</span>
                  </div>
                </>
              )}
            </div>

            {/* Scrollable file list */}
            <div className="flex-1 overflow-y-auto min-h-[calc(100vh-200px)]">
              <div className="py-2 h-full">
                {files.map((file) => (
                  <div
                    key={file.path}
                    onClick={() => handleFileSelect(file)}
                    className={`cursor-pointer px-4 py-2.5 hover:bg-gray-100 transition-colors flex items-center gap-3
                      ${selectedFile?.path === file.path ? 'bg-blue-50 text-blue-700' : 'text-gray-700'}`}
                  >
                    {/* File Icon */}
                    <span className="flex-shrink-0">
                      {file.name.endsWith('.yaml') || file.name.endsWith('.yml') ? (
                        <svg className="w-4 h-4 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                        </svg>
                      ) : file.name.match(/\.(png|jpg|jpeg|gif)$/i) ? (
                        <svg className="w-4 h-4 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                      ) : file.name.endsWith('.py') ? (
                        <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
                        </svg>
                      ) : (
                        <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                        </svg>
                      )}
                    </span>

                    {/* File Name with Star for manifest file */}
                    <div className="flex items-center gap-2 flex-1">
                      <span className="truncate text-sm font-medium tracking-wide">
                        {file.name}
                      </span>
                      {isRdfFileName(file.name) && (
                        <svg className="w-4 h-4 text-yellow-400 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                          <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                        </svg>
                      )}
                    </div>

                    {/* Edit Badge */}
                    {file.edited && (
                      <span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full uppercase tracking-wider font-medium">
                        edited
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Main content area */}
        <div className="w-full flex flex-col overflow-hidden min-h-[calc(100vh-64px)]">
          {/* Status bar */}
          {files.length > 0 && (
            <div ref={statusBarRef} className="border-b border-gray-200 bg-white sticky top-0 z-50">
              {/* Container with padding */}
              <div className="p-2">
                {/* Flex container that stacks below 1024px */}
                <div className="flex flex-col lg:flex-row lg:items-center gap-4">
                  {/* Status section */}
                  <div className="flex-grow min-w-0">
                    {uploadStatus && (
                      <div className="flex items-center gap-2 flex-wrap">
                        {/* It wraps instead of being cut off: the percentage is at the end. */}
                        <span data-testid="upload-status" title={uploadStatus.message} className={`${getStatusColor(uploadStatus.severity)} text-base min-w-0 break-words`}>
                          {shortenWords(uploadStatus.message)}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Buttons section */}
                  <div className="flex gap-2 flex-shrink-0 items-center">
                    {/* Advanced Options popover. Sits before Validate so the
                        submitter can point ModelValidator at a private
                        BioEngine (Server URL + Service ID override) or pick
                        a specific cluster on the KTH/deNBI toggle. Same
                        pattern as the Edit page's Advanced Options. */}
                    {isLoggedIn && (
                      <AdvancedOptions
                        serverUrl={conn.serverUrl}
                        onServerUrlChange={conn.setServerUrl}
                        serviceIdOverride={conn.serviceIdOverride}
                        onServiceIdOverrideChange={conn.setServiceIdOverride}
                        serviceIdPlaceholder={conn.baseRunners.activeServiceId ?? ''}
                        toggleSelected={conn.toggleSelected}
                        onSelectSite={conn.selectSite}
                        siteAvailable={{ kth: conn.baseRunners.kth.available, denbi: conn.baseRunners.denbi.available }}
                        siteLoading={conn.baseRunners.loading}
                        onReset={conn.reset}
                        isResetting={conn.isReconnecting || conn.isConnecting}
                      />
                    )}

                    <ModelValidator
                      rdfContent={getRdfFile()?.content as string}
                      isDisabled={!getRdfFile() || !server}
                      onValidationComplete={handleValidationComplete}
                      modelRunners={modelRunners}
                      hideRunnerToggle
                      availableFiles={
                        /* The tree is flattened here and nothing more. The resolver treats a
                           reference as satisfied by any file whose path ends with it after a
                           slash, so it handles the folder or zip prefix itself and does not
                           need the paths rewritten relative to the descriptor. */
                        flattenFilePaths(files)
                      }
                    />
                    {!uploadedArtifact && (
                      <HintTooltip
                        hint={
                          !isLoggedIn
                            ? 'Log in to upload your model.'
                            : isUploading
                              ? undefined
                              : !isValidated
                                ? 'Run Validate first. The manifest must pass validation before it can be uploaded.'
                                : undefined
                        }
                      >
                        <button
                          onClick={handleUpload}
                          disabled={isUploading || !isLoggedIn || !isValidated}
                          className={`px-6 py-2 rounded-md font-medium transition-colors whitespace-nowrap flex items-center gap-2
                              ${isUploading || !isLoggedIn || !isValidated
                                ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                                : 'bg-blue-600 text-white hover:bg-blue-700'}`}
                          >
                            <>
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                              </svg>
                              {!isLoggedIn
                                ? 'Please login'
                                : isUploading
                                  ? 'Uploading...'
                                  : 'Upload'}
                            </>
                        </button>
                      </HintTooltip>
                    )}
                  </div>
                </div>
              </div>

              {/* Progress bar with increased top margin */}
              {uploadStatus?.progress !== undefined && (
                <div className="mt-2"> {/* Add margin container */}
                  <LinearProgress 
                    variant="determinate" 
                    value={uploadStatus.progress} 
                    sx={{ 
                      height: 4,
                      borderRadius: 0,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Content area - update height calculation */}
          <div ref={contentAreaRef} className="flex-1 overflow-auto">
            {verificationProblems ? (
              // Before the other views: the terms and the drop zone would cover it.
              <div className="h-full flex items-center justify-center">
                <div className="mt-10 text-center max-w-2xl mx-auto">
                  <div className="flex flex-col items-center justify-center mb-8" data-testid="upload-verification-problem">
                    <div className="w-full bg-amber-50 border border-amber-200 rounded-lg p-6 text-left">
                      <div className="text-lg font-semibold text-amber-900 mb-2">
                        Some files did not arrive complete
                      </div>
                      <div className="text-amber-900">{verificationProblems}</div>
                      <div className="text-sm text-amber-800 mt-3">
                        Only the size of each file was compared, so a file can be the right size
                        and still differ from the one you sent.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        // `uploadedArtifact` is only set where a page is given an artifact.
                        if (createdArtifactId) {
                          navigate(`/edit/${encodeURIComponent(createdArtifactId)}/stage`);
                        }
                      }}
                      disabled={!createdArtifactId}
                      className="mt-4 px-6 py-3 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white rounded-lg font-medium"
                    >
                      Continue to the edit page
                    </button>
                  </div>
                </div>
              </div>
            ) : showingTos ? (
              <div className="relative">
                {/* Notification Banner */}
                <div className="sticky top-0 z-10 bg-blue-50 border-b border-blue-200 p-4 shadow-sm">
                  <div className="max-w-4xl mx-auto">
                    <div className="flex items-center space-x-3 mb-4">
                      <svg className="h-6 w-6 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                      <p className="text-blue-700 font-medium">
                        Please review our Terms of Service
                      </p>
                    </div>
                    
                    {/* Agreement Buttons */}
                    <div className="flex justify-center gap-3">
                      <button
                        onClick={() => {
                          setShowingTos(false);
                          setIsUploading(false);
                          setUploadStatus(null);
                        }}
                        className="bg-gray-100 hover:bg-gray-200 text-gray-700 px-6 py-3 rounded-lg font-medium shadow-sm transition-colors duration-150 ease-in-out flex items-center space-x-2"
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                        <span>Cancel</span>
                      </button>
                      <button
                        onClick={handleAgreeAndUpload}
                        className="bg-green-600 hover:bg-green-700 text-white px-6 py-3 rounded-lg font-medium shadow-sm transition-colors duration-150 ease-in-out flex items-center space-x-2"
                      >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                        </svg>
                        <span>I Agree and Continue Upload</span>
                      </button>
                    </div>
                  </div>
                </div>
                
                {/* Terms of Service Content */}
                <div className="mt-4">
                  <TermsOfService />
                </div>
              </div>
            ) : showDragDrop ? (
              <div className="h-full flex items-center justify-center">
                <div className="mt-10 text-center max-w-2xl mx-auto">
                  {/* Said BEFORE the work, not after it. Logged out, a package would load and the
                      whole form fill in, and only then did the buttons read "Login to Validate"
                      and "Please login". Nothing here said an account was needed, or which kind. */}
                  {!isLoggedIn && (
                    <div
                      data-testid="login-required-notice"
                      className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
                    >
                      <p className="font-semibold">You need to be logged in to upload a model.</p>
                      <p className="mt-1">
                        You can prepare and inspect a package without an account, but validating and
                        uploading need one. Log in from the menu at the top right, for example with a
                        GitHub or Google account.
                      </p>
                    </div>
                  )}
                  {uploadStatus?.message && uploadStatus.severity === 'info' && uploadStatus.progress !== undefined ? (
                    // Show loading spinner while processing
                    <div className="flex flex-col items-center justify-center mb-8">
                      <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mb-4"></div>
                      <div className="text-xl font-semibold text-gray-700 mb-2">{uploadStatus.message}</div>
                      <div className="w-64 bg-gray-200 rounded-full h-2">
                        <div 
                          className="bg-blue-600 h-2 rounded-full transition-all duration-300" 
                          style={{ width: `${uploadStatus.progress}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div 
                      {...getRootProps()} 
                      onClick={handleFileButtonClick}
                      className="border-2 border-dashed border-gray-300 rounded-lg p-12 hover:bg-gray-50 transition-colors cursor-pointer mb-8"
                    >
                      {/* Hidden inputs for file and folder selection */}
                      <input {...fileInputProps} ref={fileInputRef} />
                      <input {...customInputProps} ref={folderInputRef} style={{ display: 'none' }} />
                      
                      <div className="mb-6">
                        <div className="w-16 h-16 mx-auto mb-4">
                          <svg className="w-full h-full text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                          </svg>
                        </div>
                        {isDragActive ? (
                          <p className="text-lg text-blue-600 font-medium">Drop your files or folder here...</p>
                        ) : (
                          <>
                            <p className="text-lg text-gray-700 font-medium mb-2">
                              Drag & drop your model package here
                            </p>
                          </>
                        )}
                      </div>
                      <div className="text-sm text-gray-500 bg-blue-50 p-3 rounded-md border border-blue-100">
                        <p className="font-medium text-blue-700 mb-1">💡 Pro Tip for Large Files</p>

                        {/* Added buttons here */}
                        <div className="flex flex-col sm:flex-row justify-center gap-3 mt-4">
                          <button
                            type="button"
                            onClick={handleFolderButtonClick}
                            className="px-4 py-2 bg-blue-100 border border-blue-200 rounded-md text-blue-700 hover:bg-blue-200 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
                          >
                            <span className="flex items-center gap-1">
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                              </svg>
                              Select Folder
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={handleZipButtonClick}
                            className="px-4 py-2 bg-green-100 border border-green-200 rounded-md text-green-700 hover:bg-green-200 focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-2"
                          >
                            <span className="flex items-center gap-1">
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3M3 17V7a2 2 0 012-2h6l2 2h6a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
                              </svg>
                              Select Zip File
                            </span>
                          </button>
                        </div>
                        <p className="mb-3">For models with large files (&gt;3GB), please upload a folder instead of a ZIP archive to avoid memory issues in your browser.</p>
                        
                      </div>
                    </div>
                  )}

                  {/* Only show View My Artifacts button when logged in */}
                  {isLoggedIn && (
                    <Link
                      to="/my-artifacts"
                      className="inline-flex items-center gap-2 text-gray-600 hover:text-gray-900 mb-6 bg-gray-50 px-4 py-2 rounded-lg hover:bg-gray-100 transition-colors"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                      </svg>
                      View My Artifacts
                    </Link>
                  )}

                  <div className="space-y-4 text-left bg-gray-50 p-6 rounded-lg">
                    <h3 className="text-xl font-semibold text-gray-700 tracking-tight">
                      How to upload your model:
                    </h3>
                    <ol className="list-decimal list-inside space-y-3 text-gray-600 text-base">
                      <li className="leading-relaxed">Prepare your model package following the <a href="https://bioimage.io/docs/#/bioimageio_spec" className="text-blue-600 underline" target="_blank" rel="noreferrer">BioImage.IO specification</a></li>
                      <li className="leading-relaxed">Ensure your package includes a valid <code className="bg-gray-200 px-1.5 py-0.5 rounded text-sm font-mono">bioimageio.yaml</code> file (or <code className="bg-gray-200 px-1.5 py-0.5 rounded text-sm font-mono">rdf.yaml</code> for legacy models)</li>
                      {/* WHAT A PACKAGE MUST CONTAIN, said here rather than discovered when
                          validation refuses. This list is the checks this page actually makes: the
                          descriptor is required, and every file the descriptor names has to be in
                          the package, which is what the missing-file check enforces. It is not a
                          restatement of the whole specification, which is linked above. */}
                      <li className="leading-relaxed">Include every file the descriptor names:
                        <ul className="list-disc list-inside ml-6 mt-2 space-y-1 text-sm">
                          <li>the weight file or files under <code className="bg-gray-200 px-1 rounded text-xs font-mono">weights</code></li>
                          <li>the test inputs and test outputs it lists</li>
                          <li>the documentation file it points to, usually <code className="bg-gray-200 px-1 rounded text-xs font-mono">README.md</code></li>
                          <li>the cover image or images it lists</li>
                        </ul>
                        <span className="block mt-2 text-sm">A file the descriptor names and the package does not hold stops validation, and the message says which one.</span>
                      </li>
                      <li className="leading-relaxed">Upload using one of these methods:
                        <ul className="list-disc list-inside ml-6 mt-2 space-y-1 text-sm">
                          <li><strong>Folder upload:</strong> Drag & drop a folder containing all your model files (recommended for large files)</li>
                          <li><strong>ZIP archive:</strong> Compress all files into a ZIP</li>
                        </ul>
                      </li>
                    </ol>
                    <p className="text-sm text-gray-500 mt-6">
                      Need help? Check out our <a href="/docs" className="text-blue-600 hover:underline font-medium">documentation</a>, 
                      read our <Link to="/toc" className="text-blue-600 hover:underline font-medium">terms of service</Link>.
                    </p>
                  </div>
                </div>
              </div>
            ) : selectedFile ? (
              <div className="h-full min-h-[calc(80vh-145px)]">
                {isImageFile(selectedFile.name) ? (
                  <div className="flex flex-col items-center justify-center p-8">
                    <div className="relative w-full max-w-4xl bg-white rounded-xl shadow-lg overflow-hidden">
                      {/* File info badge */}
                      <div className="absolute top-4 right-4 bg-black/70 backdrop-blur-sm text-white px-3 py-1.5 rounded-lg text-sm font-medium z-10 flex items-center gap-2">
                        <span>{selectedFile.name.split('.').pop()?.toUpperCase() || 'Unknown'}</span>
                        <span>•</span>
                        <span>{imageDimensions ? `${imageDimensions.width}×${imageDimensions.height}` : '...'}</span>
                        <span>•</span>
                        <span>{formatFileSize(selectedFile.size)}</span>
                      </div>
                      
                      {/* Image container */}
                      <div className="relative aspect-video bg-gray-900/5 flex items-center justify-center p-4">
                        {imageUrl ? (
                          <img 
                            src={imageUrl}
                            alt={selectedFile.name}
                            className="max-w-full max-h-[70vh] h-auto object-contain rounded-lg"
                            onLoad={() => checkImageDimensions(imageUrl, selectedFile.name)}
                          />
                        ) : (
                          <div className="flex items-center justify-center h-40 w-full">
                            <div className="text-gray-400 flex flex-col items-center">
                              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mb-2"></div>
                              <span>Loading image...</span>
                            </div>
                          </div>
                        )}
                      </div>
                      
                      {/* File name footer */}
                      <div className="px-4 py-3 bg-gray-50 border-t">
                        <p className="text-sm text-gray-600 font-medium truncate">
                          {selectedFile.name}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : isRdfFileName(selectedFile.name) ? (
                  <div style={{ height: contentAreaHeight }}>
                    <RDFEditor
                      fileName={getRdfFile()?.name || BIOIMAGEIO_YAML}
                      content={openText()}
                      onChange={(value) => handleEditorChange(value, selectedFile)}
                      // What is typed now would not be sent any more.
                      readOnly={isUploading}
                      showModeSwitch={true}
                      userEmail={user?.email}
                    />
                  </div>
                ) : isTextFile(selectedFile.name) ? (
                  <div style={{ height: contentAreaHeight }}>
                    <Editor
                      // One editor for each file. Read-only, a shared one reports the text of the next file as
                      // typed into the one before.
                      key={selectedFile.path}
                      height="100%"
                      language={getEditorLanguage(selectedFile.name)}
                      value={openText()}
                      onChange={(value) => handleEditorChange(value, selectedFile)}
                      options={{
                        readOnly: isUploading,
                        minimap: { enabled: false },
                        scrollBeyondLastLine: true,
                        wordWrap: 'on',
                        lineNumbers: 'on',
                        renderWhitespace: 'selection',
                        folding: true
                      }}
                    />
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center h-full text-gray-500 gap-4">
                    <div className="bg-gray-50 p-6 rounded-lg">
                      <h3 className="font-medium text-lg mb-4">File Information</h3>
                      <div className="space-y-2">
                        <p><span className="font-medium">Name:</span> {selectedFile.name}</p>
                        <p><span className="font-medium">Size:</span> {formatFileSize(selectedFile.size)}</p>
                        <p><span className="font-medium">Type:</span> {selectedFile.name.split('.').pop()?.toUpperCase() || 'Unknown'}</p>
                      </div>
                      <p className="mt-4 text-sm text-gray-400">This file type cannot be previewed</p>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-gray-500">
                Select a file to view or edit
              </div>
            )}
          </div>

          {/* The draft's name and id, once there is one. Inside the column, so the page stays as high as
              the window and does not scroll the editor's first line under the site header. */}
          {files.length > 0 && generatedId && (
            <div ref={draftBarRef} className="border-t border-gray-200 bg-white p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="font-medium text-gray-900">
                  {findRdfFile(files)?.content &&
                    (yaml.load(findRdfFile(files)?.content as string) as RdfManifest)?.name || 'Untitled'}
                </h3>
                <span className="text-xs bg-blue-100 text-blue-800 px-2 py-1 rounded-full">
                  stage
                </span>
              </div>
              <div className="text-xs text-gray-500 font-mono flex items-center gap-1">
                {generatedEmoji && (
                  <span 
                    role="img" 
                    aria-label="model emoji"
                    className="w-5 h-5 flex items-center justify-center bg-gray-100 rounded-full text-sm"
                  >
                    {generatedEmoji}
                  </span>
                )}
                ID: 
                <span className="bg-gray-100 px-2 py-0.5 rounded">
                  {generatedId}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Add overlay for mobile when sidebar is open */}
      {isSidebarOpen && (
        <div 
          className="lg:hidden fixed inset-0 bg-black bg-opacity-50 z-30"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      {renderShaDialog()}
    </div>
  );
};

export default Upload; 