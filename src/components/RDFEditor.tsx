import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Editor from './CodeEditor';
import { useKeepPlace } from '../hooks/useKeepPlace';
import { Dialog, Switch, TextField, FormControl, FormHelperText, Autocomplete, Chip } from '@mui/material';
import yaml from 'js-yaml';
import { changeYaml } from '../utils/changeYaml';
import { describeYamlError, YamlProblem } from '../utils/yamlError';
import { injectUploaderEmail, UPLOADER_ADDED_NOTICE } from '../utils/injectUploader';
import { licenseAdvice } from '../utils/licenseAdvice';
import { extractFilePath } from '../utils/urlHelpers';
import TagSelection from './TagSelection';
import { tagCategories } from './TagSelection';

// Add debounce function at the top of the file, before interfaces
function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: NodeJS.Timeout;

  return function executedFunction(...args: Parameters<T>) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };

    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

interface Author {
  name: string;
  affiliation?: string;
  orcid?: string;
}

interface Maintainer {
  name: string;
  github_user?: string;
  email?: string;
}

interface Citation {
  text?: string;
  doi?: string;
  url?: string;
}

interface SPDXLicense {
  licenseId: string;
  name: string;
  reference: string;
}

interface RDFContent {
  type?: 'model' | 'application' | 'dataset';
  name?: string;
  description?: string;
  version?: string;
  /** A name from the SPDX list, or a file of the model with the text of its license. */
  license?: string | { source: string; sha256?: string };
  git_repo?: string;
  tags?: string[];
  authors?: Author[];
  maintainers?: Maintainer[];
  cite?: Citation[];
  links?: string[];
  source?: string;
  uploader?: {
    email: string;
    name?: string | null;
  };
}

interface RDFEditorProps {
  content: string;
  onChange: (content: string) => void;
  /** Report a text that is not valid YAML as well. Without it the page keeps the last valid one. */
  sendsInvalid?: boolean;
  readOnly?: boolean;
  /** Whether the yaml was open, kept by a page that makes this editor anew while it loads a file. */
  yamlIsOpen?: { current: boolean };
  /** Set by a page that wants the cursor in the version field of the form, until `onVersionField` says it is there. */
  wantsVersionField?: boolean;
  onVersionField?: () => void;
  showModeSwitch?: boolean;
  userEmail?: string;
  /** Named in the parse-failure message, so a package with several YAML files says which one. */
  fileName?: string;
}

// Add the getCompletion function
async function getCompletion(text: string): Promise<string[]> {
  const url = `https://www.ebi.ac.uk/ols4/api/suggest?q=${text}`;
  let response = await fetch(url);
  if (response.ok) {
    const ret = await response.json();
    let results: string[] = [];
    if (ret.response.numFound > 0) {
      results = ret.response.docs.map((d: any) => d.autosuggest);
    }
    const selectUrl = `https://www.ebi.ac.uk/ols4/api/select?q=${text}`;
    response = await fetch(selectUrl);
    if (response.ok) {
      const ret = await response.json();
      if (ret.response.numFound > 0) {
        results = results.concat(ret.response.docs.map((d: any) => d.label));
      }
    }
    results = results.filter((item, pos) => results.indexOf(item) === pos);
    return results;
  } else {
    console.error(`Failed to fetch completion from EBI OLS: ${url}`, response);
    return [];
  }
}

const RDFEditor: React.FC<RDFEditorProps> = ({
  content,
  onChange,
  readOnly = false,
  yamlIsOpen,
  wantsVersionField = false,
  onVersionField,
  showModeSwitch = true,
  userEmail,
  fileName = 'the descriptor',
  sendsInvalid = false,
}) => {
  const [isFormMode, setIsFormMode] = useState(!yamlIsOpen?.current);
  const showForm = (isForm: boolean) => {
    setIsFormMode(isForm);
    if (yamlIsOpen) yamlIsOpen.current = !isForm;
  };
  const [formData, setFormData] = useState<RDFContent>({});
  const versionField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!wantsVersionField) return;
    if (!isFormMode) { showForm(true); return; }
    // The first form is empty. Once it has its values the text in the field can be marked.
    if (!versionField.current || Object.keys(formData).length === 0) return;
    versionField.current.focus();
    versionField.current.select();
    onVersionField?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsVersionField, isFormMode, formData]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The parse failure itself, kept so it can be SHOWN. It used to be recorded as
  // `errors.yaml = 'Invalid YAML format'`, which nothing rendered, and logged to the console as a
  // minified class name. The contributor saw an empty form and no reason for it.
  const [yamlProblem, setYamlProblem] = useState<YamlProblem | null>(null);
  // Set when the uploader email was added for the contributor, so the page can say so. The file
  // used to be marked EDITED with no explanation, after being reformatted end to end.
  const [uploaderAdded, setUploaderAdded] = useState(false);

  const [editorContent, setEditorContent] = useState(content);
  const keepPlace = useKeepPlace(editorContent);
  const [licenses, setLicenses] = useState<SPDXLicense[]>([]);
  /** The path of the license, when the model gives it as a file. */
  const licenseFile = formData?.license && typeof formData.license !== 'string'
    ? extractFilePath(formData.license).replace(/^\.\//, '') || null : null;
  const licenseName = typeof formData?.license === 'string' ? formData.license.trim() : '';
  // The question before a license file is replaced. Its names stay while it closes, which takes a moment.
  const [replacing, setReplacing] = useState({ file: '', by: '', isOpen: false });
  const stopReplacing = () => setReplacing((now) => ({ ...now, isOpen: false }));
  // A license that is not in the list. It is shown as well, or the field looks as if there were none.
  const ownLicense = useMemo<SPDXLicense | null>(() => {
    const id = licenseFile ? `Custom license: ${licenseFile}` : licenseName;
    return id && !licenses.some((one) => one.licenseId === id) ? { licenseId: id, name: '', reference: '' } : null;
  }, [licenseFile, licenseName, licenses]);
  // A non-SPDX license validated as a pass with a warning beside it, which reads as a pass. This
  // states the consequence instead. It is deliberately silent when the SPDX list has not loaded:
  // an empty list means unknown, not wrong, and warning then would accuse a correct file.
  const licenseNote = licenseAdvice(
    (formData as { license?: unknown } | null)?.license,
    licenses.map((l) => l.licenseId),
  );
  const [isLoadingLicenses, setIsLoadingLicenses] = useState(false);
  const isLoadingLicensesRef = useRef(false);
  const hasFetchedLicensesRef = useRef(false);
  const [remoteSuggestions, setRemoteSuggestions] = useState<string[]>([]);
  const [isLoadingTags, setIsLoadingTags] = useState(false);
  // What the editor shows. The page sends its own content back after every change, and only something
  // else is news. An undo is that: the text before, given by the page.
  const shown = useRef<{ content: string; userEmail?: string } | null>(null);
  // Typing in one field always begins from the text before the first key. What a value looks like
  // between two keys, "a " or a text that ends in blank lines, then leaves nothing behind.
  const typing = useRef({ field: '', from: '' });
  const send = (value: string) => {
    shown.current = { content: value, userEmail };
    onChange(value);
  };

  // Combine local and remote suggestions and remove duplicates
  const tagSuggestions = Array.from(new Set([...Object.values(tagCategories).flat(), ...remoteSuggestions]));

  const validateTag = (tag: string) => {
    // Allow lowercase letters, numbers, dashes, and special characters: +*#;./%@
    return /^[a-z0-9+*#;./%@-]+$/.test(tag);
  };

  const sanitizeTag = (tag: string) => {
    // Convert to lowercase
    let sanitized = tag.toLowerCase();
    // Replace spaces and multiple consecutive dashes with a single dash
    sanitized = sanitized.replace(/\s+/g, '-').replace(/-+/g, '-');
    // Remove any characters that are not lowercase letters, numbers, or allowed special characters
    sanitized = sanitized.replace(/[^a-z0-9+*#;./%@-]/g, '');
    // Remove leading and trailing dashes
    sanitized = sanitized.replace(/^-+|-+$/g, '');
    return sanitized;
  };

  const fetchLicenses = useCallback(async () => {
    // Use refs to avoid stale closure and prevent multiple fetches
    if (isLoadingLicensesRef.current || hasFetchedLicensesRef.current) {
      return;
    }
    
    isLoadingLicensesRef.current = true;
    setIsLoadingLicenses(true);
    
    try {
      const response = await fetch('https://raw.githubusercontent.com/spdx/license-list-data/master/json/licenses.json');
      const data = await response.json();
      const formattedLicenses = data.licenses.map((license: any) => ({
        licenseId: license.licenseId,
        name: license.name,
        reference: license.reference
      }));
      setLicenses(formattedLicenses);
      hasFetchedLicensesRef.current = true;
    } catch (error) {
      console.error('Error fetching licenses:', error);
    } finally {
      isLoadingLicensesRef.current = false;
      setIsLoadingLicenses(false);
    }
  }, []); // No dependencies to prevent infinite loop

  // Update the debounced fetch function to use setRemoteSuggestions
  const debouncedFetchTags = useCallback(
    debounce(async (inputValue: string) => {
      if (!inputValue) {
        setRemoteSuggestions([]);
        return;
      }
      setIsLoadingTags(true);
      try {
        const suggestions = await getCompletion(inputValue);
        // Sanitize suggestions and remove duplicates
        const sanitizedSuggestions = Array.from(new Set(
          suggestions.map(tag => sanitizeTag(tag)).filter(tag => tag)
        ));
        setRemoteSuggestions(sanitizedSuggestions);
      } catch (error) {
        console.error('Error fetching tag suggestions:', error);
      } finally {
        setIsLoadingTags(false);
      }
    }, 300),
    []
  );

  // Parse YAML content when component mounts or content changes from parent
  useEffect(() => {
    if (shown.current?.content === content && shown.current.userEmail === userEmail) return;
    shown.current = { content, userEmail };
    typing.current.field = '';

    try {
      const parsed = (yaml.load(content) as RDFContent) || {};

      // Auto-fill the uploader email when it is missing, by editing the TEXT rather than
      // re-emitting the file. Parsing and dumping replaced the contributor's descriptor with a
      // semantically equal one: measured on a small file, comments were lost and
      // `data_range: [0.0, 1.0]` came back as a block list of 0 and 1.
      const injected = injectUploaderEmail(content, userEmail);
      if (injected.changed) {
        setEditorContent(injected.text);
        setFormData((yaml.load(injected.text) as RDFContent) || parsed);
        setUploaderAdded(true);
        send(injected.text);
      } else {
        setEditorContent(content);
        setFormData(parsed);
        setUploaderAdded(false);
      }
      setErrors({});
      setYamlProblem(null);
    } catch (error) {
      console.error('Error parsing YAML:', error);
      setEditorContent(content);
      setErrors({ yaml: 'Invalid YAML format' });
      setYamlProblem(describeYamlError(error, fileName));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, userEmail]);

  // Fetch licenses on component mount
  useEffect(() => {
    fetchLicenses();
  }, [fetchLicenses]);

  // Handle editor content changes
  const handleEditorChange = (value: string | undefined) => {
    if (!value) return;
    
    typing.current.field = '';
    setEditorContent(value);
    
    try {
      const parsed = yaml.load(value) as RDFContent;
      setFormData(parsed || {});
      setErrors({});
      setYamlProblem(null);
      send(value);
    } catch (error) {
      if (sendsInvalid) send(value);
      console.error('Error parsing YAML:', error);
      setErrors({ yaml: 'Invalid YAML format' });
      setYamlProblem(describeYamlError(error, fileName));
    }
  };

  // Update form and YAML when form fields change
  const handleFormChange = (
    field: keyof RDFContent,
    value: any,
    index?: number,
    subfield?: string
  ) => {
    const newFormData = { ...formData };

    if (index !== undefined && subfield && (field === 'authors' || field === 'maintainers' || field === 'cite')) {
      // Create a properly typed array based on the field
      let arrayField: any[] = [...(newFormData[field] as any[] || [])];
      
      arrayField[index] = {
        ...arrayField[index],
        [subfield]: value
      };
      
      // Use a type assertion that matches the expected field type
      if (field === 'authors') {
        newFormData[field] = arrayField as Author[];
      } else if (field === 'maintainers') {
        newFormData[field] = arrayField as Maintainer[];
      } else if (field === 'cite') {
        newFormData[field] = arrayField as Citation[];
      }
    } else {
      // For non-array fields or direct array assignments, use a more specific type assertion
      newFormData[field] = value;
    }

    setFormData(newFormData);
    try {
      const typedIn = Array.isArray(value) ? '' : [field, index, subfield].join(' ');
      if (!typedIn || typing.current.field !== typedIn) typing.current = { field: typedIn, from: editorContent };
      const newContent = changeYaml(typing.current.from, newFormData);
      setEditorContent(newContent);
      send(newContent);
    } catch (error) {
      console.error('Error generating YAML:', error);
    }
  };

  const addArrayItem = (field: keyof RDFContent) => {
    const newFormData = { ...formData };
    
    // Type guard to ensure we're working with array fields
    if (field === 'authors' || field === 'maintainers' || field === 'cite' || field === 'tags' || field === 'links') {
      const arrayField = [...(newFormData[field] as any[] || [])];
      
      // Add empty item based on field type
      switch (field) {
        case 'authors':
          arrayField.push({ name: '', affiliation: '', orcid: '' });
          break;
        case 'maintainers':
          arrayField.push({ name: '', github_user: '', email: '' });
          break;
        case 'cite':
          arrayField.push({ text: '', doi: '', url: '' });
          break;
        default:
          arrayField.push('');
      }
      
      // Use a type assertion that matches the expected field type
      if (field === 'authors') {
        newFormData[field] = arrayField as Author[];
      } else if (field === 'maintainers') {
        newFormData[field] = arrayField as Maintainer[];
      } else if (field === 'cite') {
        newFormData[field] = arrayField as Citation[];
      } else if (field === 'tags' || field === 'links') {
        newFormData[field] = arrayField as string[];
      }
      
      setFormData(newFormData);
      try {
        typing.current.field = '';
        const newContent = changeYaml(editorContent, newFormData);
        setEditorContent(newContent);
        send(newContent);
      } catch (error) {
        console.error('Error generating YAML:', error);
      }
    }
  };

  const removeArrayItem = (field: keyof RDFContent, index: number) => {
    const newFormData = { ...formData };
    
    // Type guard to ensure we're working with array fields
    if (field === 'authors' || field === 'maintainers' || field === 'cite' || field === 'tags' || field === 'links') {
      const arrayField = [...(newFormData[field] as any[] || [])];
      arrayField.splice(index, 1);
      
      // Use a type assertion that matches the expected field type
      if (field === 'authors') {
        newFormData[field] = arrayField as Author[];
      } else if (field === 'maintainers') {
        newFormData[field] = arrayField as Maintainer[];
      } else if (field === 'cite') {
        newFormData[field] = arrayField as Citation[];
      } else if (field === 'tags' || field === 'links') {
        newFormData[field] = arrayField as string[];
      }
      
      setFormData(newFormData);
      try {
        typing.current.field = '';
        const newContent = changeYaml(editorContent, newFormData);
        setEditorContent(newContent);
        send(newContent);
      } catch (error) {
        console.error('Error generating YAML:', error);
      }
    }
  };

  // Add more fields to the form based on the reference implementation
  const renderForm = () => (
    <div className="space-y-8 px-8 py-6 text-sm">
      {/* Add note about form limitations */}
      <div className="bg-blue-50 border border-blue-200 rounded-md p-4">
        <div className="flex">
          <div className="flex-shrink-0">
            <svg className="h-5 w-5 text-blue-400" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
            </svg>
          </div>
          <div className="ml-3 space-y-2">
            <p className="text-sm text-blue-700">
              This form contains common fields. To edit additional fields, please use the{' '}
              <button 
                onClick={() => showForm(false)}
                className="font-medium underline hover:text-blue-800"
              >
                Advanced RDF Editor
              </button>
            </p>
            <p className="text-sm text-blue-700">
              It's recommended to provide comprehensive documentation for your model. We provide a{' '}
              <a 
                href="https://bioimage.io/docs/#/model-card-template.md"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline hover:text-blue-800"
              >
                Model Card Template
              </a>
              {' '}to help you create thorough documentation that meets BioImage Model Zoo standards.
            </p>
          </div>
        </div>
      </div>

      {/* Section styling */}
      <div className="space-y-6">
        {/* Section Header */}
        <div className="border-b border-gray-200 pb-4">
          <h2 className="text-base font-semibold text-gray-900">Basic Information</h2>
          <p className="mt-1 text-sm text-gray-500">
            Basic details about your artifact
          </p>
        </div>

        {/* Form Fields with consistent spacing */}
        <div className="grid grid-cols-1 gap-6">
          <FormControl fullWidth size="small">
            <TextField
              label="Type"
              select
              value={formData.type || ''}
              onChange={(e) => handleFormChange('type', e.target.value)}
              SelectProps={{
                native: true,
              }}
              disabled={readOnly}
              size="small"
              helperText="Select the type of artifact: model, application, or dataset"
              className="bg-white rounded-md"
              InputProps={{
                className: "rounded-md",
              }}
            >
              <option value="">Select type</option>
              <option value="model">Model</option>
              <option value="application">Application</option>
              <option value="dataset">Dataset</option>
            </TextField>
          </FormControl>

          <TextField
            fullWidth
            size="small"
            label="Name"
            value={formData.name || ''}
            onChange={(e) => handleFormChange('name', e.target.value)}
            required
            error={!!errors.name}
            helperText="The name of your artifact (note: / is not allowed in the name)"
            disabled={readOnly}
            className="bg-white rounded-md"
            InputProps={{
              className: "rounded-md",
            }}
          />

          <TextField
            fullWidth
            size="small"
            label="Description"
            value={formData.description || ''}
            onChange={(e) => handleFormChange('description', e.target.value)}
            multiline
            rows={3}
            required
            disabled={readOnly}
            helperText="A detailed description of your artifact"
            className="bg-white rounded-md"
            InputProps={{
              className: "rounded-md",
            }}
          />

          <TextField
            fullWidth
            size="small"
            label="Version"
            value={formData.version || ''}
            onChange={(e) => handleFormChange('version', e.target.value)}
            inputRef={versionField}
            helperText="Version in MAJOR.MINOR.PATCH format (e.g. 0.1.0)"
            disabled={readOnly}
            className="bg-white rounded-md"
            InputProps={{
              className: "rounded-md",
            }}
          />

          <Autocomplete
            disabled={readOnly}
            fullWidth
            size="small"
            disableClearable={(licenseFile !== null) as any}
            options={ownLicense ? [ownLicense, ...licenses] : licenses}
            loading={isLoadingLicenses}
            value={ownLicense ?? licenses.find((one) => one.licenseId === licenseName) ?? null}
            onChange={(event, chosen) => {
              // Erasing the text to look for another one is no choice. The cross at the end of the field is one.
              if (!chosen && event.type === 'change') return;
              if (chosen && chosen.licenseId === ownLicense?.licenseId) return;
              // The text of the file is written by the authors. One click in a list must not take it away.
              if (licenseFile && chosen) setReplacing({ file: licenseFile, by: chosen.licenseId, isOpen: true });
              else if (!licenseFile) handleFormChange('license', chosen?.licenseId || '');
            }}
            onOpen={() => { fetchLicenses(); }}
            getOptionLabel={(option) => (option.name ? `${option.licenseId} - ${option.name}` : option.licenseId)}
            isOptionEqualToValue={(option, value) => option.licenseId === value.licenseId}
            renderInput={(params) => (
              <TextField
                {...params}
                label="License"
                disabled={readOnly}
                helperText={
                  <span>
                    Choose the license that fits you most, we recommend to use{' '}
                    <a 
                      href="https://creativecommons.org/licenses/by/4.0/" 
                      target="_blank" 
                      rel="noopener noreferrer" 
                      className="text-blue-600 hover:underline"
                    >
                      CC-BY-4.0
                    </a>
                    {' '}(free to share and adapt under the condition of attribution). 
                    For other license options, see{' '}
                    <a 
                      href="https://spdx.org/licenses" 
                      target="_blank" 
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:underline"
                    >
                      SPDX License List
                    </a>
                  </span>
                }
                className="bg-white rounded-md"
                InputProps={{
                  ...params.InputProps,
                  // Added to the class that is there, which lets the tags go on in the next line.
                  className: `${params.InputProps.className ?? ''} rounded-md`,
                }}
              />
            )}
          />

          <Dialog open={replacing.isOpen} onClose={stopReplacing} aria-labelledby="replace-license-title">
            <div className="max-w-md p-6">
              <h3 id="replace-license-title" className="text-lg font-semibold text-gray-900">Replace the license file?</h3>
              <p className="mt-2 text-sm text-gray-600">
                This model has its own license in {replacing.file}. With {replacing.by} the model no longer refers to that file. The file itself stays.
              </p>
              <div className="mt-6 flex flex-wrap justify-end gap-3">
                <button
                  type="button"
                  onClick={stopReplacing}
                  className="h-10 rounded-md border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  {`Keep ${replacing.file}`}
                </button>
                <button
                  type="button"
                  onClick={() => { handleFormChange('license', replacing.by); stopReplacing(); }}
                  className="h-10 rounded-md bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700"
                >
                  {`Use ${replacing.by}`}
                </button>
              </div>
            </div>
          </Dialog>

          <TextField
            fullWidth
            size="small"
            label="Git Repository"
            value={formData.git_repo || ''}
            onChange={(e) => handleFormChange('git_repo', e.target.value)}
            helperText="Git repository URL"
            disabled={readOnly}
            className="bg-white rounded-md"
            InputProps={{
              className: "rounded-md",
            }}
          />

          {/* Add Tags field */}
          <div>
            <div className="flex gap-2 items-start">
              <Autocomplete
                className="min-w-0 flex-1"
                multiple
                disabled={readOnly}
                freeSolo
                size="small"
                options={tagSuggestions}
                value={formData.tags || []}
                onChange={(_, newValue) => {
                  // Sanitize tags, remove duplicates, and filter out empty strings
                  const uniqueSanitizedTags = Array.from(new Set(
                    newValue
                      .map(tag => typeof tag === 'string' ? sanitizeTag(tag) : '')
                      .filter(tag => tag)
                  ));
                  handleFormChange('tags', uniqueSanitizedTags);
                }}
                onInputChange={(_, value) => {
                  if (value) {
                    debouncedFetchTags(value);
                  }
                }}
                loading={isLoadingTags}
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label="Tags"
                    placeholder="Add tags..."
                    helperText="Tags should contain only lowercase letters, numbers, dashes (-), or the following characters: +*#;./%@ (no spaces). As you type, suggestions from the EBI Ontology Lookup Service will appear. Press Enter, Tab, or Space after each tag."
                    error={!!errors.tags}
                    className="bg-white rounded-md"
                    InputProps={{
                      ...params.InputProps,
                      // Added to the class that is there, which lets the tags go on in the next line.
                      className: `${params.InputProps.className ?? ''} rounded-md`,
                    }}
                  />
                )}
                renderTags={(value, getTagProps) =>
                  value.map((option, index) => (
                    <Chip
                      {...getTagProps({ index })}
                      key={index}
                      label={option}
                      size="small"
                      disabled={readOnly}
                    />
                  ))
                }
              />
              <div>
                {!readOnly && (
                  <TagSelection 
                    onTagSelect={(tag) => {
                      const currentTags = formData.tags || [];
                      const sanitizedTag = sanitizeTag(tag);
                      if (!currentTags.includes(sanitizedTag)) {
                        handleFormChange('tags', [...currentTags, sanitizedTag]);
                      }
                    }} 
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Uploader Section */}
      <div className="space-y-6">
        <div className="border-b border-gray-200 pb-4">
          <h2 className="text-base font-semibold text-gray-900">Uploader Information</h2>
          <p className="mt-1 text-sm text-gray-500">
            Details about who is uploading this artifact
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6">
          <div className="flex gap-2">
            <TextField
              fullWidth
              size="small"
              label="Email"
              value={formData.uploader?.email || ''}
              required
              helperText="Email of the uploader (automatically set)"
              className="bg-white rounded-md"
              InputProps={{
                className: "rounded-md",
              }}
            />
            
            <TextField
              fullWidth
              size="small"
              label="Name"
              value={formData.uploader?.name || ''}
              onChange={(e) => handleFormChange('uploader', {
                ...formData.uploader,
                name: e.target.value || null
              })}
              disabled={readOnly}
              helperText="Optional name of the uploader"
              className="bg-white rounded-md"
              InputProps={{
                className: "rounded-md",
              }}
            />
          </div>
        </div>
      </div>

      {/* Authors Section */}
      <div className="space-y-6">
        <div className="border-b border-gray-200 pb-4 flex justify-between items-center">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Authors</h2>
            <p className="mt-1 text-sm text-gray-500">
              The authors who contributed to this artifact
            </p>
          </div>
          {!readOnly && (
            <button
              onClick={() => addArrayItem('authors')}
              className="inline-flex items-center px-3 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
            >
              <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              Add Author
            </button>
          )}
        </div>

        <div className="grid gap-4">
          {formData.authors?.map((author, index) => (
            <div key={index} className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
              <div className="flex justify-between items-start">
                <div className="flex-1 space-y-4">
                  <TextField
                    fullWidth
                    size="small"
                    label="Name"
                    value={author.name || ''}
                    onChange={(e) => handleFormChange('authors', e.target.value, index, 'name')}
                    required
                    disabled={readOnly}
                    className="bg-white rounded-md"
                    InputProps={{
                      className: "rounded-md",
                    }}
                  />
                  <TextField
                    fullWidth
                    size="small"
                    label="Affiliation"
                    value={author.affiliation || ''}
                    onChange={(e) => handleFormChange('authors', e.target.value, index, 'affiliation')}
                    disabled={readOnly}
                    className="bg-white rounded-md"
                    InputProps={{
                      className: "rounded-md",
                    }}
                  />
                  <TextField
                    fullWidth
                    size="small"
                    label="ORCID"
                    value={author.orcid || ''}
                    onChange={(e) => handleFormChange('authors', e.target.value, index, 'orcid')}
                    disabled={readOnly}
                    className="bg-white rounded-md"
                    InputProps={{
                      className: "rounded-md",
                    }}
                  />
                </div>
                {!readOnly && (
                  <button
                    onClick={() => removeArrayItem('authors', index)}
                    className="ml-2 p-2 text-gray-400 hover:text-red-500 rounded-full hover:bg-gray-100"
                    title="Remove Author"
                    aria-label="Remove Author"
                  >
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Maintainers Section - Similar styling to Authors */}
      <div className="space-y-6">
        <div className="border-b border-gray-200 pb-4 flex justify-between items-center">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Maintainers</h2>
            <p className="mt-1 text-sm text-gray-500">
              The maintainers who maintain this artifact. The first maintainer will be contacted for approval.
            </p>
          </div>
          {!readOnly && (
            <button
              onClick={() => addArrayItem('maintainers')}
              className="inline-flex items-center px-3 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
            >
              <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              Add Maintainer
            </button>
          )}
        </div>
        {formData.maintainers?.map((maintainer, index) => (
          <div key={index} className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
            <div className="flex justify-between items-start">
              <div className="flex-1 space-y-4">
                <TextField
                  fullWidth
                  size="small"
                  label="Name"
                  value={maintainer.name || ''}
                  onChange={(e) => handleFormChange('maintainers', e.target.value, index, 'name')}
                  required
                  disabled={readOnly}
                  className="bg-white rounded-md"
                  InputProps={{
                    className: "rounded-md",
                  }}
                />
                <TextField
                  fullWidth
                  size="small"
                  label="Github Username"
                  value={maintainer.github_user || ''}
                  onChange={(e) => handleFormChange('maintainers', e.target.value, index, 'github_user')}
                  disabled={readOnly}
                  className="bg-white rounded-md"
                  InputProps={{
                    className: "rounded-md",
                  }}
                />
                <TextField
                  fullWidth
                  size="small"
                  label="Email"
                  value={maintainer.email || ''}
                  onChange={(e) => handleFormChange('maintainers', e.target.value, index, 'email')}
                  type="email"
                  disabled={readOnly}
                  className="bg-white rounded-md"
                  InputProps={{
                    className: "rounded-md",
                  }}
                />
              </div>
              {!readOnly && (
                <button
                  onClick={() => removeArrayItem('maintainers', index)}
                  className="ml-2 p-2 text-gray-400 hover:text-red-500 rounded-full hover:bg-gray-100"
                  title="Remove Maintainer"
                  aria-label="Remove Maintainer"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Citations Section - Similar styling to Authors */}
      <div className="space-y-6">
        <div className="border-b border-gray-200 pb-4 flex justify-between items-center">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Citations</h2>
            <p className="mt-1 text-sm text-gray-500">
              How this artifact should be cited
            </p>
          </div>
          {!readOnly && (
            <button
              onClick={() => addArrayItem('cite')}
              className="inline-flex items-center px-3 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500"
            >
              <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              Add Citation
            </button>
          )}
        </div>
        {formData.cite?.map((citation, index) => (
          <div key={index} className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
            <div className="flex justify-between items-start">
              <div className="flex-1 space-y-4">
                <TextField
                  fullWidth
                  size="small"
                  label="Citation Text"
                  value={citation.text || ''}
                  onChange={(e) => handleFormChange('cite', e.target.value, index, 'text')}
                  multiline
                  rows={2}
                  disabled={readOnly}
                  className="bg-white rounded-md"
                  InputProps={{
                    className: "rounded-md",
                  }}
                />
                <TextField
                  fullWidth
                  size="small"
                  label="DOI"
                  value={citation.doi || ''}
                  onChange={(e) => handleFormChange('cite', e.target.value, index, 'doi')}
                  disabled={readOnly}
                  className="bg-white rounded-md"
                  InputProps={{
                    className: "rounded-md",
                  }}
                />
                <TextField
                  fullWidth
                  size="small"
                  label="URL"
                  value={citation.url || ''}
                  onChange={(e) => handleFormChange('cite', e.target.value, index, 'url')}
                  disabled={readOnly}
                  className="bg-white rounded-md"
                  InputProps={{
                    className: "rounded-md",
                  }}
                />
              </div>
              {!readOnly && (
                <button
                  onClick={() => removeArrayItem('cite', index)}
                  className="ml-2 p-2 text-gray-400 hover:text-red-500 rounded-full hover:bg-gray-100"
                  title="Remove Citation"
                  aria-label="Remove Citation"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="flex flex-col h-full">
      {showModeSwitch && (
        <div className="flex items-center justify-end gap-3 px-4 py-2 border-b bg-gray-50">
          {/* Also while nothing can be changed: this only changes how the text is shown. */}
          <button
            onClick={() => showForm(true)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-sm transition-colors ${
              isFormMode 
                ? 'bg-blue-100 text-blue-700 font-medium'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 5h16a1 1 0 011 1v2a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1zm0 6h16a1 1 0 011 1v2a1 1 0 01-1 1H4a1 1 0 01-1-1v-2a1 1 0 011-1zm0 6h16a1 1 0 011 1v2a1 1 0 01-1 1H4a1 1 0 01-1-1v-2a1 1 0 011-1z" />
            </svg>
            Simple RDF Form
          </button>
          <button
            onClick={() => showForm(false)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-sm transition-colors ${
              !isFormMode 
                ? 'bg-blue-100 text-blue-700 font-medium'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
            data-testid="yaml-mode-button"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
            </svg>
            Advanced RDF Editor
          </button>
          
        </div>
      )}
      
      {yamlProblem && (
        <div
          data-testid="yaml-parse-error"
          className="mx-3 mt-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900"
        >
          <p className="font-semibold">{yamlProblem.summary}</p>
          <p className="mt-1">
            Fix the file in the Advanced RDF Editor. The form is hidden so that filling it in cannot
            overwrite what you already have.
          </p>
          {yamlProblem.snippet && (
            <pre
              data-testid="yaml-parse-error-snippet"
              className="mt-2 overflow-x-auto whitespace-pre rounded bg-white/70 p-2 font-mono text-xs"
            >{yamlProblem.snippet}</pre>
          )}
        </div>
      )}

      {licenseNote && !yamlProblem && (
        <div
          data-testid="license-advice"
          className="mx-3 mt-3 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900"
        >
          {licenseNote}
        </div>
      )}

      {uploaderAdded && !yamlProblem && (
        <div
          data-testid="uploader-added-notice"
          className="mx-3 mt-3 rounded-lg border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900"
        >
          {UPLOADER_ADDED_NOTICE}
        </div>
      )}

      {isFormMode ? (
        <div className="flex-1 overflow-auto">
          {/* An unparseable descriptor must not be offered as an empty form: a contributor who
              fills it in replaces a file that had one fixable line wrong. */}
          {yamlProblem ? null : renderForm()}
        </div>
      ) : (
        // Only what the mode bar above leaves. At a plain 100% the editor was taller than its box by
        // the height of that bar, and its last lines were below the window.
        <div className="flex-1 min-h-0">
          <Editor
            height="100%"
            language="yaml"
            value={editorContent}
            onChange={handleEditorChange}
            onMount={keepPlace}
            options={{
              minimap: { enabled: false },
              scrollBeyondLastLine: true,
              wordWrap: 'on',
              lineNumbers: 'on',
              renderWhitespace: 'selection',
              readOnly
            }}
          />
        </div>
      )}
    </div>
  );
};

export default RDFEditor; 