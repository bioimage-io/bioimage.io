import { ChecklistSection } from './reviewComment';

/**
 * What a reviewer looks for before a model is accepted into the zoo.
 *
 * This used to be a local `const` inside ReviewWriter, rebuilt on every render of that dialog.
 * It is read from two places now, the dialog and the panel beside the model, and both have to
 * show the SAME list: a reviewer who ticks six items in the panel and then opens the dialog must
 * find those six ticked, against items with the same keys. Two copies drift, and the drift is
 * invisible until a generated review names an item the reviewer never saw.
 *
 * The keys are the identity of an item. A key that changes orphans whatever a reviewer has
 * already marked under the old one, so rename labels freely and keys never.
 */
export const REVIEW_SECTIONS: ChecklistSection[] = [
  {
    title: '1. Basic Information Completeness',
    items: [
      {
        label: 'Name is descriptive and follows convention',
        key: 'name_convention',
      },
      {
        label: 'Authors and maintainers properly listed',
        key: 'authors_complete',
      },
      {
        label: 'License is specified',
        key: 'license_specified',
      },
      {
        label: 'Citation information with DOI/URL included',
        key: 'citation_complete',
      },
      {
        label: 'Tags are relevant and help in discovery',
        key: 'tags_relevant',
      },
    ],
  },
  {
    title: '2. Documentation Quality',
    items: [
      {
        label: 'Description clearly explains model details',
        key: 'description_clear',
        subItems: [
          { label: "Model's purpose and use case", key: 'purpose_clear' },
          { label: 'Input data requirements', key: 'input_requirements' },
          { label: 'Expected results and output format', key: 'output_format' },
        ],
      },
      {
        label: 'Documentation includes required elements',
        key: 'documentation_complete',
        subItems: [
          { label: 'Step-by-step usage instructions', key: 'usage_instructions' },
          { label: 'Input data specifications', key: 'input_specs' },
          { label: 'Example workflow or notebook', key: 'example_workflow' },
        ],
      },
    ],
  },
  {
    title: '3. Technical Requirements',
    items: [
      {
        label: 'Input/Output specifications complete',
        key: 'io_specs_complete',
        subItems: [
          { label: 'Correct axes information', key: 'axes_info' },
          { label: 'Data types and ranges', key: 'data_types' },
          { label: 'Shape requirements', key: 'shape_reqs' },
        ],
      },
      {
        label: 'Sample data provided',
        key: 'sample_data',
        subItems: [
          { label: 'Test inputs and outputs', key: 'test_data' },
          { label: 'Sample images for verification', key: 'sample_images' },
          { label: 'Cover images showing examples', key: 'cover_images' },
        ],
      },
      {
        label: 'Model weights and architecture properly specified',
        key: 'model_specs',
      },
    ],
  },
  {
    title: '4. Visual Presentation',
    items: [
      {
        label: 'Cover images quality',
        key: 'cover_quality',
        subItems: [
          { label: 'Clear input/output examples', key: 'clear_examples' },
          { label: 'Good quality and representative', key: 'image_quality' },
          { label: 'Include scale bars where applicable', key: 'scale_bars' },
        ],
      },
      {
        label: 'Icons and badges appropriate',
        key: 'icons_appropriate',
      },
      {
        label: 'Visual documentation helps understand model',
        key: 'visual_docs',
      },
    ],
  },
  {
    title: '5. Ethical & Scientific Standards',
    items: [
      {
        label: 'Training data properly cited',
        key: 'training_data_cited',
      },
      {
        label: 'Model limitations clearly stated',
        key: 'limitations_stated',
      },
      {
        label: 'Performance metrics documented',
        key: 'metrics_documented',
      },
      {
        label: 'Potential biases disclosed',
        key: 'biases_disclosed',
      },
      {
        label: 'Compliant with data privacy guidelines',
        key: 'privacy_compliant',
      },
    ],
  },
];
