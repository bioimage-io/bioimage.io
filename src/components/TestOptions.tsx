import React, { useId } from 'react';

interface TestOptionsProps {
  customEnvironment: boolean;
  onCustomEnvironmentChange: (value: boolean) => void;
  /** The deNBI site cannot build such an environment for now: its clocks are off. */
  customEnvDisabled?: boolean;
  skipCache: boolean;
  onSkipCacheChange: (value: boolean) => void;
}

const Option: React.FC<{
  label: string;
  text: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}> = ({ label, text, checked, disabled = false, onChange }) => {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        aria-describedby={`${id}-text`}
        className="mt-0.5 h-4 w-4 flex-shrink-0 rounded border-gray-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div>
        <label htmlFor={id} className={`block text-sm font-medium ${disabled ? 'cursor-not-allowed text-gray-400' : 'cursor-pointer text-gray-900'}`}>{label}</label>
        <p id={`${id}-text`} className="mt-0.5 text-xs text-gray-500">{text}</p>
      </div>
    </div>
  );
};

/** What only a test has: the environment it runs in, and whether the files are fetched again. */
const TestOptions: React.FC<TestOptionsProps> = ({
  customEnvironment, onCustomEnvironmentChange, customEnvDisabled = false, skipCache, onSkipCacheChange,
}) => (
  <section className="space-y-4">
    <Option
      label="Custom environment"
      text={customEnvDisabled
        ? 'Not available at deNBI right now. Choose KTH below to use it.'
        : customEnvironment
          ? 'Tests in the environment the model describes. Running the model on this site always uses the standard one, so a pass here does not show that it runs there.'
          : 'Tests in the environment the model describes, not in the standard one. This takes longer.'}
      checked={customEnvironment && !customEnvDisabled}
      disabled={customEnvDisabled}
      onChange={onCustomEnvironmentChange}
    />
    <Option
      label="Skip cache"
      text="Downloads all files of the model again. For when you have just changed them."
      checked={skipCache}
      onChange={onSkipCacheChange}
    />
  </section>
);

export default TestOptions;
