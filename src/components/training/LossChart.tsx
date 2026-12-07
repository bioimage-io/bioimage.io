import React, { useRef, useState } from 'react';
import { LossSeries } from '../../utils/trainingRuns';
import {
  ChartGeometry,
  chartGeometry,
  epochNearest,
  formatLoss,
  readoutAt,
} from '../../utils/lossChartGeometry';

/**
 * The training loss of one run.
 *
 * Hand-rolled SVG because this repository carries no charting dependency and
 * one chart is not a reason to add one. The arithmetic lives in
 * `utils/lossChartGeometry.ts` and is unit-tested there; this file only turns
 * numbers into elements.
 *
 * TWO SERIES, DRAWN DIFFERENTLY ON PURPOSE. Training loss is reported every
 * epoch, so it is a line. Validation loss is reported on 6 epochs out of 50 on
 * a real run, so it is drawn as POINTS. Joining those points would draw a line
 * through forty-four values nobody measured, and the reader has no way to tell
 * an interpolation from a measurement once it is a line.
 *
 * Colours are the validated categorical pair (blue slot 1, orange slot 2):
 * adjacent-pair separation 26.6 under protanopia and 31.8 under tritanopia,
 * well above the 8 floor, with a normal-vision separation of 35.2. The orange
 * sits at 2.88:1 against white, under the 3:1 bar, which is why identity is
 * ALSO carried by the legend, by direct labels, and by the values table below
 * rather than by colour alone.
 *
 * Not animated. A functional chart in a scientific tool gains nothing from
 * motion, and a curve that grows on every five-second poll would be movement
 * the reader has to wait out before reading the number.
 *
 * This app has no dark mode (zero `dark:` classes in the whole source), so no
 * dark palette is shipped here. One chart's dark surface would be the only
 * dark surface in the product.
 */

const TRAIN_COLOUR = '#257de0';
const VAL_COLOUR = '#f47230';

const BOX = {
  width: 560,
  height: 220,
  padding: { top: 14, right: 16, bottom: 34, left: 52 },
};

export interface LossChartProps {
  series: LossSeries;
  /** Shown above the plot. Also what the accessible name is built from. */
  title?: string;
  /** Rendered beside the title, e.g. the backend that produced the curve. */
  note?: string | null;
}

const Legend: React.FC<{ hasVal: boolean }> = ({ hasVal }) => (
  <div className="flex items-center gap-4 text-xs text-gray-600">
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="inline-block w-3 h-0.5 rounded-full"
        style={{ backgroundColor: TRAIN_COLOUR }}
      />
      Training
    </span>
    {hasVal && (
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-block w-2 h-2 rounded-full"
          style={{ backgroundColor: VAL_COLOUR }}
        />
        Validation
      </span>
    )}
  </div>
);

/** The values behind the picture, for a reader who needs the numbers. */
const ValuesTable: React.FC<{ series: LossSeries }> = ({ series }) => {
  const epochs = [...new Set([...series.train, ...series.val].map((p) => p.epoch))].sort(
    (a, b) => a - b,
  );
  return (
    <div className="mt-3 max-h-56 overflow-auto rounded-lg border border-gray-200">
      <table className="w-full text-xs">
        <caption className="sr-only">Training and validation loss per epoch</caption>
        <thead className="bg-gray-50 sticky top-0">
          <tr className="text-left text-gray-600">
            <th scope="col" className="px-3 py-1.5 font-medium">
              Epoch
            </th>
            <th scope="col" className="px-3 py-1.5 font-medium">
              Training loss
            </th>
            <th scope="col" className="px-3 py-1.5 font-medium">
              Validation loss
            </th>
          </tr>
        </thead>
        <tbody>
          {epochs.map((epoch) => {
            const row = readoutAt(series, epoch);
            return (
              <tr key={epoch} className="border-t border-gray-100 text-gray-700">
                <td className="px-3 py-1.5 tabular-nums">{epoch}</td>
                <td className="px-3 py-1.5 tabular-nums">
                  {row.train === null ? '' : formatLoss(row.train)}
                </td>
                <td className="px-3 py-1.5 tabular-nums">
                  {/* Blank, never a zero and never the previous epoch's
                      number: validation did not run at this epoch. */}
                  {row.val === null ? (
                    <span className="text-gray-400">not measured</span>
                  ) : (
                    formatLoss(row.val)
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

const Crosshair: React.FC<{ geometry: ChartGeometry; series: LossSeries; epoch: number }> = ({
  geometry,
  series,
  epoch,
}) => {
  const row = readoutAt(series, epoch);
  const x = geometry.xFor(epoch);
  const lines = [
    `Epoch ${epoch}`,
    row.train === null ? null : `Training ${formatLoss(row.train)}`,
    row.val === null ? 'Validation not measured' : `Validation ${formatLoss(row.val)}`,
  ].filter(Boolean) as string[];

  // Flipped to the left near the right edge so the readout never leaves the
  // plot. Measured off the longest line rather than a fixed guess.
  const boxWidth = Math.max(...lines.map((l) => l.length)) * 6.1 + 16;
  const flip = x + boxWidth + 10 > geometry.plot.x + geometry.plot.width;
  const boxX = flip ? x - boxWidth - 8 : x + 8;

  return (
    <g pointerEvents="none">
      <line
        x1={x}
        x2={x}
        y1={geometry.plot.y}
        y2={geometry.plot.y + geometry.plot.height}
        stroke="#9ca3af"
        strokeWidth={1}
        strokeDasharray="3 3"
      />
      {row.train !== null && (
        <circle cx={x} cy={geometry.yFor(row.train)} r={4} fill={TRAIN_COLOUR} stroke="#fff" strokeWidth={2} />
      )}
      {row.val !== null && (
        <circle cx={x} cy={geometry.yFor(row.val)} r={4.5} fill={VAL_COLOUR} stroke="#fff" strokeWidth={2} />
      )}
      <g transform={`translate(${boxX}, ${geometry.plot.y + 4})`}>
        <rect
          width={boxWidth}
          height={lines.length * 15 + 10}
          rx={6}
          fill="#111827"
          fillOpacity={0.92}
        />
        {lines.map((line, i) => (
          <text key={line} x={8} y={19 + i * 15} fill="#f9fafb" fontSize={11}>
            {line}
          </text>
        ))}
      </g>
    </g>
  );
};

// The default heading is "Loss", not "Training loss": the chart plots the
// validation series too, and a heading naming one of two series told a reader
// the other was something else. The table's column headers still say
// "Training loss" and "Validation loss", because there they name a column
// each and that is exactly what they are.
const LossChart: React.FC<LossChartProps> = ({ series, title = 'Loss', note }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverEpoch, setHoverEpoch] = useState<number | null>(null);
  const [showValues, setShowValues] = useState(false);

  const geometry = chartGeometry(series, BOX);

  if (geometry.empty) {
    // Said in words rather than drawn as an empty box. A micro-SAM run reports
    // no loss arrays at all, which is a property of the backend and not a
    // failure of the run, so this is a normal state to be in.
    return (
      <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-xs text-gray-500">
        This run reported no loss values. The training backend records them only for some model
        families, so a run without a curve is not a run that went wrong.
      </div>
    );
  }

  const handleMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    // The SVG is scaled by its viewBox, so a client pixel is not a user-space
    // pixel. Converting through the rendered width is what keeps the crosshair
    // under the pointer at every container size.
    const scale = BOX.width / (rect.width || BOX.width);
    setHoverEpoch(epochNearest(geometry, (event.clientX - rect.left) * scale));
  };

  const described = [
    `${title}.`,
    `${series.train.length} training point(s) over ${geometry.xDomain[1] + 1} epoch(s),`,
    series.train.length
      ? `from ${formatLoss(series.train[0].value)} to ${formatLoss(
          series.train[series.train.length - 1].value,
        )}.`
      : '',
    series.val.length
      ? `${series.val.length} validation measurement(s).`
      : 'No validation measurements.',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 mb-2">
        <div className="flex items-baseline gap-2">
          <h4 className="text-sm font-semibold text-gray-800">{title}</h4>
          {note && <span className="text-xs text-gray-500">{note}</span>}
        </div>
        <button
          type="button"
          onClick={() => setShowValues((v) => !v)}
          className="text-xs font-medium text-indigo-600 hover:text-indigo-700 transition-colors active:scale-[0.98]"
          aria-expanded={showValues}
        >
          {showValues ? 'Hide values' : 'Show values'}
        </button>
      </div>

      <Legend hasVal={series.val.length > 0} />

      <svg
        ref={svgRef}
        viewBox={`0 0 ${BOX.width} ${BOX.height}`}
        className="w-full h-auto mt-1 touch-none"
        role="img"
        aria-label={described}
        onPointerMove={handleMove}
        onPointerLeave={() => setHoverEpoch(null)}
      >
        <title>{described}</title>

        {/* Recessive grid: present enough to read a value off, quiet enough
            not to compete with two thin series. */}
        {geometry.yTicks.map((tick) => (
          <g key={`y${tick.value}`}>
            <line
              x1={geometry.plot.x}
              x2={geometry.plot.x + geometry.plot.width}
              y1={tick.pos}
              y2={tick.pos}
              stroke="#f3f4f6"
              strokeWidth={1}
            />
            <text
              x={geometry.plot.x - 8}
              y={tick.pos + 3}
              textAnchor="end"
              fontSize={10}
              fill="#6b7280"
            >
              {tick.label}
            </text>
          </g>
        ))}

        {geometry.xTicks.map((tick) => (
          <text
            key={`x${tick.value}`}
            x={tick.pos}
            y={geometry.plot.y + geometry.plot.height + 16}
            textAnchor="middle"
            fontSize={10}
            fill="#6b7280"
          >
            {tick.label}
          </text>
        ))}
        <text
          x={geometry.plot.x + geometry.plot.width / 2}
          y={BOX.height - 4}
          textAnchor="middle"
          fontSize={10}
          fill="#9ca3af"
        >
          epoch
        </text>

        {/* Training: one line through every reported epoch. */}
        {geometry.trainPath && (
          <path
            d={geometry.trainPath}
            fill="none"
            stroke={TRAIN_COLOUR}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Validation: points only. The gaps ARE the information. */}
        {geometry.valMarkers.map((marker) => (
          <circle
            key={`v${marker.epoch}`}
            cx={marker.x}
            cy={marker.y}
            r={4}
            fill={VAL_COLOUR}
            stroke="#ffffff"
            strokeWidth={2}
          />
        ))}

        {/* A single-point run would otherwise be an invisible line. */}
        {geometry.trainMarkers.length === 1 && (
          <circle
            cx={geometry.trainMarkers[0].x}
            cy={geometry.trainMarkers[0].y}
            r={4}
            fill={TRAIN_COLOUR}
            stroke="#ffffff"
            strokeWidth={2}
          />
        )}

        {hoverEpoch !== null && (
          <Crosshair geometry={geometry} series={series} epoch={hoverEpoch} />
        )}
      </svg>

      {series.val.length > 0 && series.val.length < series.train.length && (
        <p className="mt-1 text-[11px] text-gray-500">
          Validation ran on {series.val.length} of {series.train.length} epochs, so its points are
          not joined. The gaps are epochs where it was not measured.
        </p>
      )}

      {showValues && <ValuesTable series={series} />}
    </div>
  );
};

export default LossChart;
