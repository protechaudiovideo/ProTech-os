import { useId } from 'react';
import { rackArtModel } from '@shared/rack-art';
import { originModels } from '@shared/rack-origin-models';
import type { ArtDevice } from './EquipmentArt';
import { Panel, Port } from './RackPanelArt';

const ink = '#080b0f';
const edge = '#515760';
function Grille({ x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  const id = useId();
  return <g>
    <defs><pattern id={id} width="20" height="18" patternUnits="userSpaceOnUse" fill={ink}>
      <rect x="1" width="13" height="6" rx="3" />
      <rect x="6" y="9" width="13" height="6" rx="3" />
    </pattern></defs>
    <rect x={x} y={y} width={width} height={height} fill={`url(#${id})`} />
  </g>;
}

function Power({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`} stroke="#d3d7df" strokeWidth="1.6" fill={ink}>
    <circle r="12" stroke={edge} />
    <path d="M-3 -5a6 6 0 1 0 6 0M0 -8V0" />
  </g>;
}

function Inlet({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`} data-jack="power">
    <rect x="-23" y="-18" width="46" height="36" rx="3" fill={ink} stroke={edge} strokeWidth="3" />
    <path d="M-11 1v8M0 -8v8M11 1v8" stroke="#c0c5c9" strokeWidth="3" />
  </g>;
}

function AudioPair({ x, y }: { x: number; y: number }) {
  return <g data-jack="rca-pair" fill={ink} strokeWidth="4">
    <circle cx={x} cy={y-13} r="8" stroke="#e9e3d2" />
    <circle cx={x} cy={y+13} r="8" stroke="#cb4c41" />
  </g>;
}

function Block({ x, y, dark }: { x: number; y: number; dark?: boolean }) {
  return <g transform={`translate(${x} ${y})`}>
    <rect width="48" height="19" fill={dark ? ink : '#508264'} stroke={edge} />
    <path d="M3 9h42" stroke={dark ? '#a3aab4' : ink} strokeWidth="10" strokeDasharray="5 3" />
  </g>;
}

function HomeAmp({ sub, rear }: { sub: boolean; rear: boolean }) {
  if (!rear) return <Panel>
    <Power x={sub ? 127 : 910} y={45} />
    {sub ? <>
      <rect x="887" y="26" width="28" height="38" rx="4" fill="#34383e" stroke={edge} />
      <circle cx="901" cy="39" r="9" stroke="#e9edf1" fill="none" strokeWidth="2" />
      <path d="M891 50l10-17 10 17Z" />
      <text x="901" y="60" textAnchor="middle" fontSize="7">ORIGIN</text>
    </> : <>
      <text x="85" y="47" letterSpacing="4" fontSize="20" fontWeight="bold">ORIGIN</text>
      <text x="85" y="58" letterSpacing="6" fontSize="9">ACOUSTICS</text>
      <rect x="320" y="14" width="360" height="62" rx="5" fill={ink} />
      {Array.from({ length: 8 }, (_, i) => <g key={i} transform={`translate(${353+i*42} 43)`}>
        <circle r="3" fill="#d9e7f7" /><text textAnchor="middle" y="14" fontSize="7">{2*i+1} · {2*i+2}</text>
      </g>)}
    </>}
  </Panel>;
  if (sub) return <Panel>
    <AudioPair x={110} y={45} /><AudioPair x={140} y={45} />
    {[32,60].map(y => <circle key={y} cx="189" cy={y} r="6" fill={ink} stroke="#aaa" />)}
    <rect x="235" y="44" width="19" height="9" fill={ink} stroke={edge} />
    {['CROSSOVER','PHASE','VOLUME'].map((label,i) => <g key={label} transform={`translate(${294 + i*58} 51)`}>
      <circle r="16" fill={ink} stroke={edge} /><path d="M0 -14v7" stroke="#fff" />
      <text y="-23" textAnchor="middle" fontSize="6">{label}</text>
    </g>)}
    {[0,1,2,3].map(i => <circle key={i} cx={530+i*42} cy="48" r="14" fill={i%2 ? ink : '#a22a2a'} stroke="#ab9159" strokeWidth="4" />)}
    <rect x="760" y="31" width="24" height="10" fill="#a43131" />
    <rect x="831" y="26" width="27" height="38" fill={ink} stroke={edge} /><Inlet x={907} y={45} />
  </Panel>;
  return <Panel>
    <Inlet x={91} y={45} /><rect x="121" y="24" width="27" height="42" fill={ink} stroke={edge} />
    <Block x={175} y={14} dark /><Block x={175} y={55} dark />
    {[31,59].map(y => <circle key={y} cx="274" cy={y} r="6" fill={ink} stroke={edge} />)}
    <rect x="292" y="6" width="34" height="78" fill="#898e94" /><AudioPair x={309} y={45} />
    {[332,646].map(x => <g key={x}>
      {[0,1,2,3].map(i => <AudioPair key={i} x={x+16+i*48} y={45} />)}
      {[17,53].map(y => <g key={y}><Block x={x+192} y={y} dark /><Block x={x+240} y={y} dark /></g>)}
    </g>)}
  </Panel>;
}

// Origin PRO series datasheets, page 3. Eight-channel versions rearrange
// the entire rear panel and omit the Dante expansion slot.
function ProRear({ tall, banks, dante }: { tall: boolean; banks: number; dante: boolean }) {
  if (banks === 4) return <>
    {tall && <Grille x={13} y={8} width={803} height={52} />}
    <g transform={tall ? 'translate(0 65)' : undefined}>
      <Port x={45} y={30} />
      <Grille x={70} y={10} width={70} height={67} />
      <Block x={150} y={17} />
      {[225,253].map(x => <circle key={x} cx={x} cy="28" r="8" fill={ink} stroke="#cea968" strokeWidth="3" />)}
      {[0,1,2,3].map(i => <g key={i}>
        <Block x={290+i*69} y={15} /><Block x={290+i*69} y={54} />
        <AudioPair x={590+i*31} y={45} />
      </g>)}
      <Grille x={705} y={8} width={95} height={71} /><Inlet x={854} y={45} />
    </g>
  </>;
  return <>
    {tall && <Grille x={25} y={15} width={385} height={150} />}
    <g transform={tall ? 'translate(448 6)' : undefined}>
      <Port x={40} y={27} />
      {dante ? <Port x={40} y={63} /> : <rect x="22" y="49" width="36" height="27" fill={ink} stroke={edge} />}
      <Block x={76} y={15} />
      {!tall && <Grille x={70} y={45} width={125} height={35} />}
      {[148,174].map(x => <circle key={x} cx={x} cy="27" r="8" fill={ink} stroke="#cea968" strokeWidth="3" />)}
      <AudioPair x={210} y={42} /><AudioPair x={238} y={42} />
      <Block x={260} y={15} /><Block x={260} y={53} />
      <Block x={321} y={15} />{banks === 2 && <Block x={321} y={53} />}
      <Inlet x={412} y={42} />
    </g>
  </>;
}

export function originArt(device: ArtDevice, face: 'front' | 'rear') {
  const d = rackArtModel(device);
  if (!d || !originModels.includes(d)) return;
  const rear = face === 'rear';
  if (d.model === 'SUBA150' || d.model === 'A1650') return <HomeAmp rear={rear} sub={d.model === 'SUBA150'} />;
  const banks = Number(d.model.split('.')[1].replace('D', ''));
  const tall = d.ru === 2;
  const half = !tall && banks < 4;
  const w = half ? 455 : 910;
  const body = <g>
    <rect x="1" y="1" width={w-2} height={tall ? 178 : 88} fill="#20242a" stroke="#414751" strokeWidth="2" />
    {rear ? <ProRear tall={tall} banks={banks} dante={d.model.endsWith('D')} /> : <>
      <rect x="13" y="13" width={w-26} height="63" rx="4" fill="none" stroke={ink} strokeWidth="2" />
      <text x="33" y="33" fill="#62afe7" letterSpacing="4" fontSize="10">ORIGIN</text>
      <text x="31" y="57" fontSize="27" letterSpacing="1">PRO</text>
      <path d="M68 62l10-16 8 11" fill="none" stroke="#62afe7" strokeWidth="2" />
      {[24,34,44,54,64].map(y => <rect key={y} x="110" y={y-2} width="8" height="5" rx="2" fill="#b5c5d4" />)}
      <path d="M130 20V70" stroke="#9ca5ae" strokeDasharray="2 2" />
      <text x={w-28} y="30" fontSize="9" letterSpacing="2" textAnchor="end">{d.model.replace('PROA','ProA')}</text>
      {tall && <><Grille x={16} y={93} width={394} height={55} /><Grille x={500} y={93} width={394} height={55} />
        <Power x={455} y={119} /><path d="M7 150H903" stroke={ink} strokeWidth="5" /></>}
    </>}
  </g>;
  if (half && device.width === 'half') return <svg width="100%" height="100%" viewBox="0 0 455 90"
    aria-hidden="true" fill="#d3d7df" fontFamily="Arial, sans-serif" preserveAspectRatio="none">{body}</svg>;
  return <Panel tall={tall}><g transform={`translate(${half && rear ? 500 : 45} 0)`}>{body}</g></Panel>;
}
