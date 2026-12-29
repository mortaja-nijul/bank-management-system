/** The bank's logo: an ear of paddy from the fields of the north. */
const grains: [number, number, number][] = [[60, 28, 0], [48, 40, -28], [45, 56, -34], [43, 72, -40], [72, 40, 28], [75, 56, 34], [77, 72, 40]];
export const Mark = ({ size = 36, on = 'main' }: { size?: number; on?: 'main' | 'white' }) => {
  const [ground, ear, arc] = on === 'main' ? ['var(--main)', '#ffffff', '#f2b441'] : ['#ffffff', '#1d4fa8', '#e09a1a'];
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden>
      <circle cx="60" cy="60" r="60" fill={ground} />
      <path d="M60 98V44" stroke={ear} strokeWidth="4.5" strokeLinecap="round" />
      {grains.map(([x, y, turn]) => <ellipse key={`${x}-${y}`} rx="5.3" ry="11.5" fill={ear} transform={`translate(${x} ${y}) rotate(${turn})`} />)}
      <path d="M60 98C44 98 30 90 23 76M60 98c16 0 30-8 37-22" stroke={arc} strokeWidth="5" fill="none" strokeLinecap="round" />
    </svg>
  );
};
