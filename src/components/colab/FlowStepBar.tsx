import React from 'react';
import { FLOW_STEPS, FlowStep, FlowStepId } from './datasetFlow';

/**
 * The five steps of the flow as one bar: where you are, what is done, and what
 * is not usable yet. A done, open or unknown step is a link to its page; a
 * locked step is disabled and its tooltip names the step to finish first. An
 * unknown step is drawn plain: no tick, no circle, nothing it has not measured. No guide text:
 * the bar itself says what comes next.
 */
export interface FlowStepBarProps {
  steps: FlowStep[];
  onGo: (step: FlowStepId) => void;
}

const labelOf = (id: FlowStepId) => FLOW_STEPS.find((s) => s.id === id)?.label ?? id;

const Check: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

const FlowStepBar: React.FC<FlowStepBarProps> = ({ steps, onGo }) => (
  <nav aria-label="Steps" data-testid="flow-step-bar" className="w-full overflow-x-auto">
    <ol className="flex items-center min-w-max">
      {steps.map((step, i) => {
        const locked = step.state === 'locked';
        const active = step.state === 'active';
        const done = step.state === 'done';
        return (
          <li key={step.id} className="flex items-center">
            {i > 0 && (
              <span
                aria-hidden="true"
                className={`mx-2 h-px w-6 sm:w-10 ${steps[i - 1].state === 'done' ? 'bg-purple-300' : 'bg-gray-200'}`}
              />
            )}
            <button
              type="button"
              onClick={() => !active && !locked && onGo(step.id)}
              disabled={locked}
              aria-current={active ? 'step' : undefined}
              title={locked && step.lockedBy ? `Finish ${labelOf(step.lockedBy)} first` : undefined}
              data-testid={`flow-step-${step.id}`}
              data-state={step.state}
              className={[
                'group flex items-center gap-2 rounded-full pl-1 pr-3 py-1 text-sm transition-[background-color,transform] duration-150',
                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-500',
                active ? 'bg-purple-50 font-semibold text-purple-800 cursor-default' : '',
                done ? 'text-gray-700 hover:bg-gray-100 active:scale-[0.97]' : '',
                step.state === 'open' ? 'text-gray-700 hover:bg-gray-100 active:scale-[0.97]' : '',
                step.state === 'unknown' ? 'text-gray-500 hover:bg-gray-100 hover:text-gray-700 active:scale-[0.97]' : '',
                locked ? 'text-gray-400 cursor-not-allowed' : '',
              ].join(' ')}
            >
              <span
                aria-hidden="true"
                className={[
                  'flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold tabular-nums',
                  active ? 'bg-purple-600 text-white' : '',
                  done ? 'bg-purple-100 text-purple-700' : '',
                  step.state === 'open' ? 'border border-gray-300 text-gray-600' : '',
                  locked ? 'border border-gray-200 text-gray-300' : '',
                  step.state === 'unknown' ? 'text-gray-400' : '',
                ].join(' ')}
              >
                {done ? <Check /> : i + 1}
              </span>
              <span className="whitespace-nowrap">{step.label}</span>
              {done && <span className="sr-only">(done)</span>}
              {locked && <span className="sr-only">(locked)</span>}
            </button>
          </li>
        );
      })}
    </ol>
  </nav>
);

export default FlowStepBar;
