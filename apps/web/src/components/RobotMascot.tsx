export type RobotState = 'idle' | 'listening' | 'thinking' | 'responding' | 'error';

export function RobotMascot({ state, size = 36 }: { state: RobotState; size?: number }) {
  const eye = state === 'error' ? '#E43B4F' : state === 'listening' ? '#1BA672' : '#FFB36B';
  return (
    <svg className={`robot robot-${state}`} width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path className="robot-antenna" d="M24 12V6" stroke="#2B1B3D" strokeWidth="3" strokeLinecap="round" />
      <circle className="robot-antenna" cx="24" cy="5" r="3.5" fill={eye} />
      <rect x="3" y="21" width="6" height="12" rx="3" fill="#2B1B3D" />
      <rect x="39" y="21" width="6" height="12" rx="3" fill="#2B1B3D" />
      <rect x="7" y="12" width="34" height="30" rx="12" fill="#fff" stroke="#2B1B3D" strokeWidth="3" />
      <rect x="12" y="19" width="24" height="15" rx="7" fill="#2B1B3D" />
      <g className="robot-eyes" fill={eye}><circle cx="19" cy="25" r="3" /><circle cx="29" cy="25" r="3" /></g>
      <path className="robot-mouth" d="M20 30.5h8" stroke={eye} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
