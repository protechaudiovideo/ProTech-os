// Front-panel wordmarks. Keep lettering independent of installed system fonts.
type Position = { x: number; y: number; width: number };

export function OvrCMark({ x, y, width }: Position) {
  return <svg data-mark="ovrc" x={x} y={y} width={width} height={width * .48} viewBox="0 0 100 48">
    <g fill="none" stroke="#e7ebef" strokeWidth="5.5">
      <circle cx="16" cy="16" r="12.5" />
      <path d="M15 3.5Q25 3.5 31 14L40 29 50 12Q54 5 61 4M56 30V16Q56 4 72 4M97 9a12.5 12.5 0 1 0 0 14" />
    </g>
    <text x="50" y="45" fontSize="14" textAnchor="middle" letterSpacing="2" fill="#d4dae1">enabled</text>
  </svg>;
}

export function WattBoxMark({ x, y, width, color = false }: Position & { color?: boolean }) {
  return <svg data-mark="wattbox" x={x} y={y} width={width} height={width * .2} viewBox="0 0 160 32" fill="#f1f2f4">
    <path d="M0 2H8L11 15 13 2H20L23 15 26 2H34L27 26H20L17 15 15 26H7Z" />
    <path d="M31 2H46L37 13H45L24 31 31 18H24Z" fill={color ? '#ffb326' : '#f1f2f4'} />
    <path d="M40 22L45 17 49 26H41ZM49 2H68V9H62V26H54V9H49ZM69 2H88V9H83V26H75V9H69Z" />
    <g fill={color ? '#ffae1c' : '#f1f2f4'} fillRule="evenodd">
      <path d="M91 2H103C112 2 114 10 109 13C116 17 113 26 104 26H91ZM99 8V11H102Q106 9.5 102 8ZM99 16V20H103Q107 18 103 16Z" />
      <path d="M126 1a13 13 0 1 0 0 26a13 13 0 1 0 0-26M126 9a5 5 0 1 0 0 10a5 5 0 1 0 0-10" />
      <path d="M135 2H145L148 8 152 2H160L153 14 160 26H151L147 19 144 26H135L143 14Z" />
    </g>
  </svg>;
}
