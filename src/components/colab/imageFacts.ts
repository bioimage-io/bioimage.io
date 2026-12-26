/**
 * What an image says about itself beyond its size in pixels. Only what the
 * file really states: a fact that is not there is left out, never guessed.
 */
export interface ImageFacts {
  channels?: number;
  timePoints?: number;
  slices?: number;
  /** One pixel in the plane, as text: "0.65 × 0.65 µm". */
  pixelSize?: string;
}

const UNITS: Record<string, string> = {
  micrometer: 'µm', micrometre: 'µm', micron: 'µm', um: 'µm', nanometer: 'nm', nanometre: 'nm',
  millimeter: 'mm', millimetre: 'mm', angstrom: 'Å',
};

const number = (value: number) => String(value >= 1000 ? Math.round(value) : Number(value.toPrecision(4)));

/** The facts of an OME-Zarr image: its axes, and the shape and scale of its finest level. */
export function ngffFacts(
  attrs: unknown,
  axes: readonly { name: string }[],
  finest: { path: string; shape: readonly number[] },
  /** Which dimension holds the channels, as the viewer decided it. */
  channelAxis: number | null,
): ImageFacts {
  // Axes that do not fit the dimensions say nothing about them.
  const fits = axes.length === finest.shape.length;
  const at = (name: string) => axes.findIndex((axis) => axis.name.toLowerCase() === name);
  const count = (name: string) => (fits && at(name) >= 0 ? Number(finest.shape[at(name)]) || undefined : undefined);
  const facts: ImageFacts = {
    channels: channelAxis === null ? undefined : Number(finest.shape[channelAxis]) || undefined,
    timePoints: count('t'), slices: count('z'),
  };

  const root = attrs as any;
  if (!fits) return facts;
  const multiscales: any[] = root?.ome?.multiscales ?? root?.multiscales ?? [];
  const same = (path: unknown) => typeof path === 'string' && (path === finest.path || finest.path.endsWith(`/${path}`));
  for (const multiscale of Array.isArray(multiscales) ? multiscales : []) {
    const level = multiscale?.datasets?.find?.((d: any) => same(d?.path));
    if (!level) continue;
    const scaleOf = (owner: any): number[] | undefined =>
      owner?.coordinateTransformations?.find?.((t: any) => t?.type === 'scale' && Array.isArray(t.scale))?.scale;
    const own = scaleOf(level);
    const all = scaleOf(multiscale);
    const size = (name: string) => Number(own?.[at(name)]) * (all ? Number(all[at(name)]) : 1);
    const unitOf = (name: string) => multiscale.axes?.[at(name)]?.unit;
    const unit = unitOf('x');
    // Without a unit the numbers mean nothing to a reader.
    if (typeof unit === 'string' && unit === unitOf('y') && size('x') > 0 && size('y') > 0) {
      facts.pixelSize = `${number(size('x'))} × ${number(size('y'))} ${UNITS[unit.toLowerCase()] ?? unit}`;
    }
    break;
  }
  return facts;
}
