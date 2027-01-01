// Front faces drawn at a common scale. The unused space above short boxes is intentional.
import { useId } from 'react';
import { QscMark } from './BrandMarks';
import type { ArtDevice } from './EquipmentArt';
import { Panel } from './RackPanelArt';

const models = [
  [/\bcore[ -]?nano\b/i, 'core-nano'],
  [/\bPROA250\.1\b/i, 'proa250-1'],
  [/\bAC-MX-42\b|AVPro.*(?:18\s*Gbps.*4[x×]2|4[x×]2 HDMI Matrix)/i, 'ac-mx-42'],
  [/\bIP2IR(?:-P)?\b|iTach.*\bto IR Converter\b/i, 'ip2ir'],
  [/\bClickShare\s+C[ -]?10\b/i, 'c-10'],
  [/\bX1 TV Box\b/i, 'x1'],
  [/\bmini[ -]?pc\b/i, 'mini-pc'],
] as const;

type Model = typeof models[number][1];

export function compactFront(device: ArtDevice, rear = false) {
  const name = [device.manufacturer, device.model].join(' ');
  if (/\b(?:mount|rack kit|bracket|remote|cable|adapter|stand|license|flasher)\b/i.test(name)) return;
  const model = models.find(([test]) => test.test(name))?.[1];
  if (!model || (rear && model!=='ip2ir')) return;
  const mounted = model === 'core-nano' || model === 'proa250-1';
  const art = <Faceplate model={model} rear={rear} />;
  if (device.width === 'half') return art;
  // A full-width allocation can still contain a half-rack unit and its extension ear.
  return <svg width="100%" height="100%" className="block" aria-hidden>
    {mounted && <Panel />}
    <svg x={mounted ? '4.5%' : 0} width={mounted ? '45.5%' : '53%'} height="100%">{art}</svg>
  </svg>;
}

function Faceplate({ model, rear }: { model: Model; rear: boolean }) {
  const mesh = useId();
  const chassis = '#20242a';
  const edge = '#414751';
  const black = '#0e1115';
  return <svg width="100%" height="100%" viewBox="0 0 460 90" preserveAspectRatio="xMidYMax meet"
    data-front={rear ? undefined : model} data-rear={rear ? model : undefined} aria-hidden="true" className="pointer-events-none block" fontFamily="Arial, sans-serif" fill="#e2e5eb">
    {model === 'core-nano' && <>
      <defs>
        <pattern id={mesh} width="9.25" height="9.25" x="92" y="21" patternUnits="userSpaceOnUse">
          <circle cx="4.6" cy="4.6" r="3.75" fill={black} />
        </pattern>
      </defs>
      <rect x="1" y="1" width="458" height="88" rx="2" fill={chassis} stroke={edge} />
      <QscMark x={14} y={19} width={60} />
      <g fontWeight="900">
        <text x="14" y="40" fontSize="8" letterSpacing="1">Q-SYS</text>
        <text x="14" y="47" fontSize="7" letterSpacing=".65">CORE NANO</text>
        <text x="14" y="53" fontSize="5" letterSpacing=".5">NETWORK I/O</text>
        <text x="14" y="59" fontSize="5" letterSpacing=".5">PROCESSOR</text>
      </g>
      <rect x="87" y="16" width="278" height="56" rx="6" fill="#343a42" stroke={black} strokeWidth="2" />
      <rect x="92" y="21" width="268" height="46" fill={'url(#' + mesh + ')'} />
      <rect x="382" y="16" width="58" height="56" rx="6" fill={black} stroke={edge} />
      <rect x="390" y="25" width="11" height="6" rx="1" fill="#60bdff" />
      <rect x="390" y="35" width="11" height="6" rx="1" fill={edge} />
      <text x="402" y="30" fontSize="6" fontWeight="bold">POWER</text>
      <text x="402" y="40" fontSize="6">ID</text>
      <path d="M409 38h6v6" fill="none" stroke="white" />
      <circle cx="415" cy="54" r="10" fill={chassis} stroke={edge} />
    </>}
    {model === 'proa250-1' && <>
      <rect x="1" y="1" width="458" height="88" rx="2" fill={chassis} stroke={edge} />
      <rect x="15" y="14" width="430" height="62" rx="3" fill="none" stroke={black} strokeWidth="2" />
      <text x="36" y="33" fontSize="9" textLength="51" lengthAdjust="spacing" fill="#62afe7">ORIGIN</text>
      <path d="M37 56V37h9a5 5 0 0 1 0 10h-9m14 9V37h9a5 5 0 0 1 0 10h-9m8 0q6 0 6 6v3M64 41a11 11 0 1 1 16 15" fill="none" stroke="#f6f7fa" strokeWidth="2.2" />
      <path d="M64 63l11-16 6 9" stroke="#62afe7" fill="none" strokeWidth="2" />
      <path d="M128 20V70" stroke="#969da4" strokeDasharray="2 2" />
      {[24,34,44,54,64].map((y,i) => <rect key={y} x="111" y={y-2} width="8" height="5" rx="2.5" fill={i === 4 ? '#54565d' : '#bde9f9'} />)}
      <g fill="none" stroke="#c4c8d2">
        <path d="M141 22a3 3 0 1 0 4 0M143 20v5M143 51v3m-3 3v-3h6v3M139 63q4-4 8 0m-7 2q3-3 6 0m-4 1h2" />
      </g>
      <text x="143" y="36" textAnchor="middle" fontSize="5">I N</text>
      <text x="143" y="46" textAnchor="middle" fontSize="5">O U T</text>
      <text x="434" y="29" fontSize="7" textAnchor="end" letterSpacing="2">ProA250.1</text>
    </>}
    {model === 'ac-mx-42' && <>
      <rect x="1" y="49" width="458" height="40" rx="2" fill={chassis} stroke={edge} />
      <g fill="#f6f7fa">
        <path fillRule="evenodd" d="M26 78l10-21 10 21h-5l-2-5h-6l-2 5ZM34.5 70h3L36 66ZM39 58h5l4.5 11 4.5-11h5L48.5 79Z" />
        <text x="56" y="72" fontSize="13" fontWeight="900" textLength="19" lengthAdjust="spacingAndGlyphs">Pro</text>
        <path d="M77 65h17l5 7H77Z" fill="#a6ce36" />
        <text x="77" y="71" fontSize="8" fontWeight="bold" textLength="18" lengthAdjust="spacingAndGlyphs" fill={chassis}>edge</text>
        <text x="78" y="79" fontSize="6" textAnchor="middle" letterSpacing=".5">AC-MX-42</text>
      </g>
      {[131,212,293].map((x,i) => <g key={x} transform={'translate(' + x + ',59)'} fontSize="4.8" fontWeight="bold">
        <rect width={i === 2 ? 67 : 81} height="25" rx="4" stroke="#e6e7e9" fill="none" />
        <circle cx="12" cy="12" r="5" fill={black} stroke={edge} />
        {i < 2 ? <>
          <text x="6" y="-1">OUT {i+1}</text>
          <text x="12" y="22" textAnchor="middle">SELECT</text>
          {[28,43,58,73].map((cx,j) => <g key={cx}>
            <text x={cx} y="11" textAnchor="middle">IN {j+1}</text>
            <circle cx={cx} cy="18" r="2.3" fill={i === j ? '#bee3a0' : '#08090c'} />
          </g>)}
        </> : <>
          <text x="4" y="-1">AUDIO</text><text x="37" y="-1">SCALER</text>
          <circle cx="43" cy="12" r="5" fill={black} stroke={edge} />
          <text x="27" y="14" textAnchor="middle">SELECT</text>
          <path d="M12 17v3h13M48 12h10v6" stroke="#f3f4f6" fill="none" />
          <circle cx="28" cy="20" r="2" fill="black" /><circle cx="58" cy="20" r="2" fill="black" />
        </>}
      </g>)}
      <circle cx="372" cy="67" r="8.5" fill="#170e12" stroke="#040306" />
      <text x="372" y="83" fontSize="5" textAnchor="middle">IR EYE</text>
      <rect x="390" y="72" width="15" height="6" rx="2" fill="#101113" stroke="#8c8c8c" />
      <text x="393" y="84" fontSize="5">USB CTRL/ISP</text>
      <path d="M430 60a5 5 0 1 0 0 10M439 60a5 5 0 1 0 0 10M434 65h4" stroke="#e2e5eb" strokeWidth="2" fill="none" />
    </>}
    {model === 'ip2ir' && <g transform="translate(145 31)">
      <rect x="1" y="1" width="168" height="57" rx="5" fill={chassis} stroke={edge} />
      <rect x="8" y="8" width="153" height="42" fill={black} />
      {rear ? <>
        <rect x="9" y="9" width="151" height="40" fill="#bf2821" />
        {[40,85,130].map(x => <g key={x} data-ir="output">
          <rect x={x-2.5} y="14" width="5" height="4" fill="#201e23" />
          <circle cx={x} cy="32" r="8" fill="#070709" stroke="#d2c7b3" strokeWidth="2" />
        </g>)}
      </> : <>
        <rect x="13" y="15" width="34" height="29" fill="#c1bdb4" />
        <path d="M16 22h7v-5h12v5h9v17H16Z" fill="#050507" />
        <circle cx="72" cy="30" r="8" fill="#030305" stroke="#5d5f64" />
        <circle cx="72" cy="30" r="2" fill="#e6dfc9" />
        <circle cx="134" cy="30" r="6" fill="#1a1214" stroke="#414751" />
        <text x="134" y="45" fontSize="6" textAnchor="middle">IR LEARN</text>
      </>}
    </g>}
    {model === 'mini-pc' && <g transform="translate(110 12)">
      <rect x="1" y="1" width="238" height="76" rx="6" fill={chassis} stroke={edge} strokeWidth="2" />
      <rect x="9" y="7" width="222" height="62" rx="4" fill="none" stroke={black} />
      <circle cx="34" cy="41" r="10" fill="#131416" stroke="#72beff" strokeWidth="2" />
      <circle cx="131" cy="41" r="5" fill="#040506" stroke="#797979" />
      {[153,191].map(x => <g key={x}>
        <rect x={x} y="34" width="26" height="13" rx="2" fill="#07090b" stroke="#92969a" strokeWidth="2" />
        <path d={'M' + (x+3) + ' 38h20'} stroke="#5483b4" strokeWidth="4" />
      </g>)}
    </g>}
    {model === 'c-10' && <g transform="translate(95 28)">
      <rect x="1" y="5" width="268" height="55" rx="5" fill={chassis} stroke={edge} strokeWidth="2" />
      <path d="M1 27h30q3 0 3 3v14q0 4 4 4h194q4 0 4-4V30q0-3 3-3h30" stroke={black} strokeWidth="2" fill="none" />
      <circle cx="58" cy="27" r="2" fill="black" />
      <rect x="78" y="22" width="27" height="12" rx="2" fill="#050607" stroke="#aaaab1" />
      <path d="M81 25h21" stroke="#828389" strokeWidth="2" />
      <rect x="121" y="24" width="18" height="8" rx="4" fill="#070708" stroke="#c1c2c8" strokeWidth="2" />
      <g transform="translate(188 27)" fill="none" stroke="#959ca6" strokeWidth="1.6">
        <path d="M0 0v9h4a2.25 2.25 0 0 0 0-4.5H0h4A2.25 2.25 0 0 0 4 0ZM9 10V3a3 3 0 1 1 6 0v7M9 5h6M18 10V0h4a2.5 2.5 0 0 1 0 5h-4 4q2 0 3 5M34 0h-2a4.5 4.5 0 0 0 0 9h2M32 4.5h3m9 0h2" />
        <circle cx="39.5" cy="4.5" r="4.5" />
      </g>
    </g>}
    {model === 'x1' && <g transform="translate(47 47)">
      <path d="M2 2H364L330 42H36Z" fill={chassis} stroke={edge} strokeWidth="2" />
      <text x="183" y="22" textAnchor="middle" fontSize="13" letterSpacing="-.5" fill="#c2c1c4">xfinity</text>
      <path d="M174 36h18" stroke="#eceef4" strokeWidth="2" />
    </g>}
  </svg>;
}
