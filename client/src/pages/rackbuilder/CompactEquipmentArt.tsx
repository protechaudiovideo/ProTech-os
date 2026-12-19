// Front faces drawn at a common scale. The unused space above short boxes is intentional.
import { useId } from 'react';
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

export function compactFront(device: ArtDevice) {
  const name = [device.manufacturer, device.model].join(' ');
  if (/\b(?:mount|rack kit|bracket|remote|cable|adapter|stand|license|flasher)\b/i.test(name)) return;
  const model = models.find(([test]) => test.test(name))?.[1];
  if (!model) return;
  const mounted = model === 'core-nano' || model === 'proa250-1';
  const art = <Faceplate model={model} />;
  if (device.width === 'half') return art;
  // A full-width allocation can still contain a half-rack unit and its extension ear.
  if (mounted) return <span className="relative block h-full w-full">
    <Panel />
    <span className="absolute inset-y-0 left-[4.5%] w-[45.5%]">{art}</span>
  </span>;
  return <span className="block h-full w-[53%]">{art}</span>;
}

function Faceplate({ model }: { model: Model }) {
  const id = useId();
  const metal = 'url(#' + id + 'metal)';
  const rim = 'url(#' + id + 'rim)';
  return <svg width="100%" height="100%" viewBox="0 0 460 90" preserveAspectRatio="xMidYMax meet"
    data-front={model} aria-hidden="true" className="pointer-events-none block" fontFamily="Arial, sans-serif" fill="#e2e5eb">
    <defs>
      <linearGradient id={id + 'metal'} x2="0" y2="1">
        <stop stopColor="#62646a" /><stop offset=".08" stopColor="#383a3e" />
        <stop offset=".88" stopColor="#202125" /><stop offset="1" stopColor="#0b0b0e" />
      </linearGradient>
      <linearGradient id={id + 'rim'}>
        <stop stopColor="#323336" /><stop offset=".07" stopColor="#85868b" />
        <stop offset=".17" stopColor="#303034" /><stop offset=".82" stopColor="#1c1d20" />
        <stop offset=".95" stopColor="#45464a" /><stop offset="1" stopColor="#17181a" />
      </linearGradient>
    </defs>
    {model === 'core-nano' && <>
      <defs>
        <pattern id={id + 'mesh'} width="9.25" height="9.25" x="92" y="21" patternUnits="userSpaceOnUse">
          <circle cx="4.6" cy="4.6" r="3.75" fill="#040506" />
        </pattern>
      </defs>
      <rect x="1" y="1" width="458" height="88" rx="4" fill={metal} stroke="#73747b" />
      <path d="M5 2H455" stroke="#bcbfc3" />
      <g fontWeight="900">
        <text x="14" y="31" fontStyle="italic" fontSize="21" textLength="60" lengthAdjust="spacingAndGlyphs">QSC</text>
        <text x="14" y="40" fontSize="8">Q-SYS</text>
        <text x="14" y="47" fontSize="7">CORE NANO</text>
        <text x="14" y="53" fontSize="5">NETWORK I/O</text>
        <text x="14" y="59" fontSize="5">PROCESSOR</text>
      </g>
      {[87, 382].map(x => <g key={x}>
        <rect x={x} y="18" width={x === 87 ? 278 : 58} height="55" rx="8" fill="#86878c" />
        <rect x={x} y="16" width={x === 87 ? 278 : 58} height="55" rx="8" fill="#454649" stroke="#151517" strokeWidth="2" />
      </g>)}
      <rect x="92" y="21" width="268" height="46" fill={'url(#' + id + 'mesh)'} />
      <rect x="390" y="25" width="11" height="6" rx="1" fill="#60bdff" />
      <rect x="390" y="35" width="11" height="6" rx="1" fill="#28282a" />
      <text x="402" y="30" fontSize="6" fontWeight="bold">POWER</text>
      <text x="402" y="40" fontSize="6">ID</text>
      <path d="M409 38h6v6" fill="none" stroke="white" />
      <circle cx="415" cy="54" r="10" fill={metal} stroke="black" />
    </>}
    {model === 'proa250-1' && <>
      <rect x="1" y="1" width="458" height="88" rx="3" fill={metal} stroke="#58595f" />
      <rect x="15" y="14" width="430" height="62" rx="3" fill="#242529" stroke="#09090a" strokeWidth="2" />
      <text x="36" y="33" fontSize="9" letterSpacing="3" fill="#73bded">ORIGIN</text>
      <path d="M37 56V37h9a5 5 0 0 1 0 10h-9m15 9V37h9a5 5 0 0 1 0 10h-9m8 0q7 0 7 9m3-3a11 11 0 1 1 15 2" fill="none" stroke="#f6f7fa" strokeWidth="2.2" />
      <path d="M65 63l11-16 9 9" stroke="#5ea9ee" fill="none" strokeWidth="2" />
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
      <rect x="1" y="49" width="458" height="40" rx="2" fill={metal} stroke="#707178" />
      <text x="24" y="77" fontSize="25" fontWeight="900" letterSpacing="-3">AV</text>
      <text x="55" y="72" fontSize="13" fontWeight="bold">Pro<tspan fill="#a6ce36">edge</tspan></text>
      <text x="79" y="79" fontSize="6" textAnchor="middle">AC-MX-42</text>
      {[131,212,293].map((x,i) => <g key={x} transform={'translate(' + x + ',59)'} fontSize="4.8" fontWeight="bold">
        <rect width={i === 2 ? 67 : 81} height="25" rx="4" stroke="#e6e7e9" fill="none" />
        <circle cx="12" cy="12" r="5" fill={metal} stroke="black" />
        <text x="5" y="22">SELECT</text>
        {i < 2 ? <>
          <text x="6" y="-1">OUT {i+1}</text>
          {[28,44,60,76].map((cx,j) => <g key={cx}>
            <text x={cx} y="11" textAnchor="middle">IN {j+1}</text>
            <circle cx={cx} cy="18" r="2.3" fill={i === j ? '#bee3a0' : '#08090c'} />
          </g>)}
        </> : <>
          <text x="4" y="-1">AUDIO</text><text x="37" y="-1">SCALER</text>
          <circle cx="43" cy="12" r="5" fill={metal} stroke="black" />
          <path d="M12 18h12M48 12h10v6" stroke="#f3f4f6" fill="none" />
          <circle cx="28" cy="18" r="2" fill="black" /><circle cx="58" cy="18" r="2" fill="black" />
        </>}
      </g>)}
      <circle cx="372" cy="67" r="8.5" fill="#170e12" stroke="#040306" />
      <text x="372" y="83" fontSize="5" textAnchor="middle">IR EYE</text>
      <rect x="390" y="72" width="15" height="6" rx="2" fill="#101113" stroke="#8c8c8c" />
      <text x="393" y="84" fontSize="5">USB CTRL/ISP</text>
      <text x="425" y="70" fontSize="13" fontWeight="bold">CE</text>
    </>}
    {model === 'ip2ir' && <g transform="translate(145 31)">
      <rect x="1" y="1" width="168" height="57" rx="7" fill={metal} stroke="#5a5b5e" />
      <rect x="8" y="8" width="153" height="42" fill="#17171b" stroke="#060607" />
      <rect x="84" y="9" width="77" height="40" fill="#bf2821" />
      <rect x="13" y="15" width="34" height="29" fill="#c1bdb4" />
      <path d="M16 22h7v-5h12v5h9v17H16Z" fill="#050507" />
      <circle cx="60" cy="30" r="8" fill="#030305" stroke="#5d5f64" />
      <circle cx="60" cy="30" r="2" fill="#e6dfc9" />
      {[97,123,149].map(x => <g key={x}>
        <rect x={x-2.5} y="15" width="5" height="5" fill="#201e23" />
        <circle cx={x} cy="31" r="6.2" fill="#070709" stroke="#d2c7b3" strokeWidth="2" />
      </g>)}
    </g>}
    {model === 'mini-pc' && <g transform="translate(110 12)">
      <rect x="1" y="1" width="238" height="76" rx="10" fill={rim} stroke="#66686e" />
      <rect x="9" y="7" width="222" height="62" rx="6" fill={metal} stroke="#131516" />
      <circle cx="34" cy="41" r="10" fill="#131416" stroke="#72beff" strokeWidth="2" />
      <circle cx="131" cy="41" r="5" fill="#040506" stroke="#797979" />
      {[153,191].map(x => <g key={x}>
        <rect x={x} y="34" width="26" height="13" rx="2" fill="#07090b" stroke="#92969a" strokeWidth="2" />
        <path d={'M' + (x+3) + ' 38h20'} stroke="#5483b4" strokeWidth="4" />
      </g>)}
    </g>}
    {model === 'c-10' && <g transform="translate(95 28)">
      <rect x="15" y="44" width="240" height="17" rx="8" fill="#141417" />
      <rect x="1" y="2" width="268" height="54" rx="8" fill={rim} stroke="#5f5f64" />
      <path d="M1 27h30q3 0 3 3v14q0 4 4 4h194q4 0 4-4V30q0-3 3-3h30" stroke="#0c0d10" strokeWidth="2" fill="none" />
      <circle cx="58" cy="27" r="2" fill="black" />
      <rect x="78" y="22" width="27" height="12" rx="2" fill="#050607" stroke="#aaaab1" />
      <path d="M81 25h21" stroke="#828389" strokeWidth="2" />
      <rect x="121" y="24" width="18" height="8" rx="4" fill="#070708" stroke="#c1c2c8" strokeWidth="2" />
      <text x="201" y="40" fill="#101114" fontSize="8" fontWeight="bold">BARCO</text>
    </g>}
    {model === 'x1' && <g transform="translate(47 47)">
      <path d="M2 2H364L330 42H36Z" fill={rim} stroke="#101013" />
      <path d="M8 2H358L327 38H39Z" fill="#55545b" stroke="#78777b" strokeWidth="2" />
      <text x="183" y="22" textAnchor="middle" fontSize="11" fill="#c2c1c4">xfinity</text>
      <path d="M174 36h18" stroke="#eceef4" strokeWidth="2" />
    </g>}
  </svg>;
}
