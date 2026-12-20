import { OvrCMark, WattBoxMark } from './PowerMarks';

// Plain seven-segment digits, no halos or reflected light.
function Meter({ x, y, digits }: { x: number; y: number; digits: string }) {
  const segments = ['M3 1h13', 'M17 3v12', 'M17 18v12', 'M3 32h13', 'M1 18v12', 'M1 3v12', 'M3 16.5h13'];
  const lit: Record<string, string> = { 0: '012345', 1: '12', 2: '01643' };
  return <g transform={`translate(${x} ${y}) skewX(-5)`} stroke="#7dadff" strokeWidth="2.7">
    {[...digits].map((digit, i) => <g key={i} transform={`translate(${i * 24} 0)`}>
      {segments.map((d, j) => lit[digit]?.includes(String(j)) && <path key={j} d={d} />)}
    </g>)}
  </g>;
}

export function WattBoxDisplay() {
  return <g data-front="wb-800-fp" fontSize="7">
    <WattBoxMark x={60} y={12} width={102} />
    <path d="M60 47h105" stroke="#518cff" strokeWidth="4" />
    <OvrCMark x={60} y={62} width={42} />
    <text x="116" y="79">WB-800-FP</text>
    <circle cx="267" cy="45" r="12" fill="#0e1115" stroke="#4976c5" strokeWidth="2" />
    <path d="M263 41a6 6 0 1 0 8 0M267 37v8" fill="none" stroke="#92caff" strokeWidth="2" />
    {['INTERNET', 'SAFE VOLTAGE', 'SAFE VOLTAGE ENABLED', 'GROUNDED'].map((s, i) => <g key={s}>
      <circle cx="300" cy={19+i*17} r="3" fill="#6cb9ff" /><text x="311" y={22+i*17}>{s}</text>
    </g>)}
    <text x="437" y="15">VOLTAGE</text><Meter x={422} y={26} digits="120" />
    <text x="564" y="15">CURRENT</text><Meter x={558} y={26} digits="10" />
    {[0, 1, 2, 3].map(i => <g key={i}><circle cx={650+i*19} cy="45" r="3" fill="#6cb9ff" />
      <text x={650+i*19} y="59" textAnchor="middle">{i+1}</text></g>)}
    {[0, 1].map(i => <g key={i}>
      <circle cx="746" cy={28+i*34} r="11" fill="#0e1115" stroke="#747b84" />
      <path d={`M740 ${28+i*34}h12`} stroke="#dae0e8" strokeWidth="2" />
      <rect x={796+i*30} y="38" width="14" height="29" stroke="#c1c5c9" strokeWidth="3" fill="#0e1115" />
    </g>)}
    <path d="M746 22v12" stroke="#dae0e8" strokeWidth="2" />
    <text x="795" y="28">USB POWER</text>
    <rect x="876" y="16" width="57" height="55" rx="3" fill="#0e1115" stroke="#7d828c" strokeWidth="2" />
    <path d="M890 27v16M919 29v14M900 60v-5a5 5 0 0 1 10 0v5Z" stroke="#abb0b8" strokeWidth="5" />
    <text x="904" y="83" textAnchor="middle">ACCESSORY OUTLET</text>
  </g>;
}

export function BatteryBackup() {
  return <g data-front="wb-ups-1100">
    <WattBoxMark x={64} y={14} width={132} />
    <path d="M64 89H178" stroke="#518cff" strokeWidth="5" />
    <OvrCMark x={64} y={143} width={50} />
    {[0, 1].map(i => <path key={i} d={`M${497 + i * 180} 9v162`} stroke="#0e1115" strokeWidth="148" strokeDasharray="8 6" />)}
    <rect x="778" y="9" width="157" height="162" rx="3" fill="#14171a" stroke="#414751" strokeWidth="2" />
    <rect x="789" y="31" width="135" height="87" fill="#102d78" stroke="#5977b4" />
    <Meter x={795} y={39} digits="120" />
    <Meter x={795} y={78} digits="120" />
    <g fontSize="8"><text x="869" y="49">INPUT</text><text x="869" y="87">OUTPUT</text></g>
    <path d="M870 61h43M870 99h43" stroke="#9cceff" strokeWidth="9" strokeDasharray="7 2" />
    {['ON / MUTE', 'SELECT', 'OFF / ENTER'].map((s,i) => <g key={s}>
      <text x={811+i*46} y="138" textAnchor="middle" fontSize="7">{s}</text>
      <rect x={791+i*46} y="148" width="40" height="7" fill="#a8abb1" />
    </g>)}
  </g>;
}
