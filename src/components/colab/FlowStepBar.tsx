import React, { useEffect, useRef, useState } from 'react';
import { Tooltip } from '@mui/material';
import { pageOwnsKey } from '../annotate/hooks/useLabelNumberKeys';
import { FlowStep, FlowStepId } from './datasetFlow';

/**
 * The five steps of the flow as one bar: where you are, what is done, and what
 * cannot be used yet. The number before a step is also its key. On the right
 * stands the page's one way forward (`next`).
 *
 * A step that cannot be used yet stays reachable and says what is missing, on
 * hover, focus, tap and key. A `disabled` button would say it to a mouse only.
 *
 * An unknown step is drawn plain: nothing it has not measured.
 */
export interface FlowStepBarProps {
  steps: FlowStep[];
  /** Also called for the step the page is on: the dataset page shows a part of itself for it. */
  onGo: (step: FlowStepId) => void;
  next?: React.ReactNode;
}

/** What is missing, by the step that has to be done first. */
const MISSING: Record<FlowStepId, string> = {
  data: 'Add an image first',
  labels: 'Add a label first',
  annotate: 'Annotate an image first',
  train: 'Train a model first',
  evaluate: '',
};

const Check: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true" className="text-purple-600">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

const FlowStepBar: React.FC<FlowStepBarProps> = ({ steps, onGo, next }) => {
  const [hint, setHint] = useState<FlowStepId | null>(null);
  const buttons = useRef<Partial<Record<FlowStepId, HTMLButtonElement | null>>>({});

  const press = (step: FlowStep) => {
    if (step.state !== 'locked') {
      setHint(null);
      onGo(step.id);
      return;
    }
    // Focus, so that a screen reader says it too.
    buttons.current[step.id]?.focus();
    setHint(step.id);
  };

  // Keys 1 to 5, not while typing, in a dialog (see pageOwnsKey) or in a menu.
  const pressRef = useRef(press);
  pressRef.current = press;
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const step = /^[1-5]$/.test(e.key) && !e.repeat ? stepsRef.current[Number(e.key) - 1] : undefined;
      if (!step || !pageOwnsKey(e) || document.querySelector('[role="menu"]')) return;
      e.preventDefault();
      pressRef.current(step);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    // The button goes to a line of its own before it covers a step.
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <nav aria-label="Steps" data-testid="flow-step-bar" className="min-w-0 max-w-full grow overflow-x-auto py-0.5">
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
                    className={`mx-1 h-px w-3 ${steps[i - 1].state === 'done' ? 'bg-purple-300' : 'bg-gray-200'}`}
                  />
                )}
                <Tooltip
                  title={locked && step.lockedBy ? MISSING[step.lockedBy] : `Key ${i + 1}`}
                  describeChild
                  open={hint === step.id}
                  onOpen={() => setHint(step.id)}
                  onClose={() => setHint((shown) => (shown === step.id ? null : shown))}
                >
                  <button
                    ref={(el) => { buttons.current[step.id] = el; }}
                    type="button"
                    onClick={() => press(step)}
                    aria-disabled={locked || undefined}
                    aria-current={active ? 'step' : undefined}
                    aria-keyshortcuts={String(i + 1)}
                    data-testid={`flow-step-${step.id}`}
                    data-state={step.state}
                    className={[
                      'flex items-center gap-1.5 rounded-lg border px-1.5 py-1.5 text-sm transition-[background-color,border-color,transform] duration-150 motion-reduce:transition-none',
                      'focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-600',
                      active ? 'border-purple-300 bg-purple-50 font-semibold text-purple-800' : 'border-transparent',
                      locked ? 'cursor-help text-gray-400' : 'cursor-pointer active:scale-[0.97]',
                      !locked && !active ? 'text-gray-700 hover:border-gray-300 hover:bg-gray-50' : '',
                    ].join(' ')}
                  >
                    <span
                      aria-hidden="true"
                      className={[
                        'flex h-6 w-6 items-center justify-center rounded-md border text-xs font-semibold tabular-nums',
                        active ? 'border-purple-600 bg-purple-600 text-white' : '',
                        done ? 'border-purple-200 bg-purple-100 text-purple-700' : '',
                        step.state === 'open' || step.state === 'unknown' ? 'border-gray-300 bg-white text-gray-600' : '',
                        locked ? 'border-gray-200 bg-white text-gray-400' : '',
                      ].join(' ')}
                    >
                      {i + 1}
                    </span>
                    <span className="whitespace-nowrap">{step.label}</span>
                    {done && <Check />}
                    {done && <span className="sr-only">(done)</span>}
                    {locked && <span className="sr-only">(locked)</span>}
                  </button>
                </Tooltip>
              </li>
            );
          })}
        </ol>
      </nav>
      {next && <div className="ml-auto flex-shrink-0" data-testid="next-step">{next}</div>}
    </div>
  );
};

export default FlowStepBar;
