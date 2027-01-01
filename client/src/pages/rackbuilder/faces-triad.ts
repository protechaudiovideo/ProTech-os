import type { SignalUnit } from '@shared/signal-types';
import { socket, type Socket, type TerminalLayout } from './terminal-parts';

// Triad PAMP V2 installation guide, p. 1. The four-zone chassis leaves
// the unused positions empty. Each bridge spans a single zone's L/R pairs.
function powerAmp(zones: 4 | 8): TerminalLayout {
  const sockets: Socket[] = [
    socket('iec-v',62,48,66,86,'AC IN'),
    socket('ir',188,26,36,42,'IN','trigger-in','trigger'),
    socket('ir',188,70,36,42,'OUT','trigger-out','trigger'),
    socket('stereo',224,48,29,76,'OUT','loop','analog'),
  ];
  for (let i=0; i<zones; i++) {
    const x = 270+i*46;
    sockets.push(socket('knob',x-22,64,16,20),
      socket('stereo',x,48,27,76,i ? 'Z'+(i+1) : 'Z1/G','in'+(i+1),'analog'));
  }
  sockets.push(socket('dip',637,26,zones===8 ? 52 : 30,40,'BRIDGE'),
    socket('dip',637,70,zones===8 ? 52 : 30,40,'GLOBAL'));
  const columns = zones/2;
  for (let i=0; i<zones; i++) {
    const zone = i+1;
    const x = 713+(i%columns)*41;
    const y = i<columns ? 27 : 69;
    sockets.push(
      socket('phoenix',x,y,20,40,zone+'L','z'+zone+'-left','speaker',['bridge'+zone]),
      socket('phoenix',x+20,y,20,40,zone+'R','z'+zone+'-right','speaker',['bridge'+zone]),
    );
  }
  return { name:'Rear panel', width:900, height:96, sockets }; // design-exception: Scaled PAMP rear-panel coordinates.
}

// TS-AMS8-V2 / TS-AMS16 installation guide, p. 1. Digital jacks sit in
// their own bank and share source numbers with the second half of the RCAs.
function matrix(count: 8 | 16): TerminalLayout {
  const tall = count===16;
  const sockets: Socket[] = tall ? [
    socket('iec-v',64,91,76,98,'AC IN'),
    socket('ir',128,77,36,40,'ASG','assignable','trigger'),
    socket('ir',164,35,34,40,'1–8','trigger1','trigger'),
    socket('ir',164,77,34,40,'9–16','trigger2','trigger'),
    socket('rj45',129,148,52,55,'LAN'),
  ] : [
    socket('iec',80,47,88,80,'AC IN'),
    socket('rj45',168,60,53,56,'LAN'),
    socket('ir',241,25,36,42,'1–8','trigger1','trigger'),
    socket('ir',241,68,36,42,'ASG','assignable','trigger'),
  ];
  for (let n=1; n<=count; n++) {
    const x = (tall ? 196 : 276)+(n-1)*29;
    sockets.push(socket('stereo',x,tall ? 62 : 47,28,76,'IN '+n,'in'+n,'analog'));
  }
  for (let n=count/2+1; n<=count; n++) {
    const x = (tall ? 660 : 513)+(n-count/2-1)*(tall ? 29 : 37);
    sockets.push(socket('coax',x,tall ? 41 : 25,tall ? 28 : 36,40,'C'+n,'coax'+n,'coax'),
      socket('optical',x,tall ? 82 : 68,tall ? 28 : 36,40,'T'+n,'optical'+n,'optical'));
  }
  for (let n=1; n<=count; n++) {
    const x = (tall ? 428 : 657)+(n-1)*29;
    sockets.push(socket('stereo',x,tall ? 140 : 47,28,76,'Z'+n,'out'+n,'analog'));
  }
  return { name:'Rear panel', width:916, height:tall ? 184 : 94, sockets }; // design-exception: Scaled 1U and 2U matrix coordinates.
}

// TS-SA1-200 guide rev. B, p. 1. From the back, R is left of L. Positive
// posts sit above negative. Sub out is above the stereo line outputs.
function streamingAmp(): TerminalLayout {
  return { name:'Rear panel', width:524, height:164, sockets:[ // design-exception: Scaled SA1 chassis and binding post coordinates.
    socket('iec',65,108,96,91,'AC IN'),
    socket('ir',151,87,43,42,'IR 1','ir1','ir'),
    socket('ir',151,132,43,42,'IR 2','ir2','ir'),
    socket('hdmi-v',189,116,32,78,'eARC','arc','hdmi'),
    socket('coax',237,38,54,47,'WI-FI'),
    socket('rj45',233,97,54,46,'LAN'),
    socket('usb-a',233,139,52,34,'USB','usb','usb'),
    socket('coax',283,84,44,44,'COAX','coax','coax'),
    socket('optical',283,131,44,46,'OPT','optical','optical'),
    socket('stereo',323,114,35,78,'IN','line-in','analog'),
    socket('coax',361,50,40,45,'SUB','sub','sub'),
    socket('stereo',361,114,35,78,'OUT','line-out','analog'),
    socket('posts-v',415,85,60,134,'RIGHT','right','speaker'),
    socket('posts-v',475,85,60,134,'LEFT','left','speaker'),
  ] };
}

// Shure BLX4R quick start, SLX-D guide, and each dual receiver's rear
// product photo. Both dual receivers put output 2 to the viewer's left.
// The original SLXD4D has Ethernet in the middle. The half-rack revision
// moves it next to the power input.
function shure(model: 'BLX4R' | 'SLXD4' | 'SLXD4D' | 'SLXD4D+'): TerminalLayout {
  const blx = model==='BLX4R';
  const width = model==='SLXD4D' ? 1420 : 710;
  const sockets = [socket('bnc',66,80,94,132,'ANT B','antenna-B','antenna')];
  const output = (n: number, x: number, aux: number) => {
    sockets.push(socket('xlr-m',x,70,model==='SLXD4D+' ? 85 : 100,120,blx ? 'MIC' : 'OUT '+n,'xlr-'+n,'balanced'),
      socket('trs',aux,85,76,100,blx ? 'INST' : 'AUX '+n,'jack-'+n,blx ? 'analog' : 'balanced'));
  };
  switch (model) {
    case 'BLX4R':
      sockets.push(socket('dc',177,85,100,90,'12–15V'));
      output(1,356,482);
      sockets.push(socket('knob',556,87,54,78,'VOL'));
      break;
    case 'SLXD4':
      sockets.push(socket('dc',148,85,68,90,'15V'),socket('rj45',229,85,85,91,'LAN'));
      output(1,408,505);
      break;
    case 'SLXD4D':
      sockets.push(socket('dc',228,85,68,90,'15V'));
      output(2,346,436);
      sockets.push(socket('rj45',705,85,85,91,'LAN'));
      output(1,1054,1144);
      break;
    case 'SLXD4D+':
      sockets.push(socket('dc',148,85,68,90,'15V'),socket('rj45',218,85,70,91,'LAN'));
      output(2,305,390);
      output(1,473,558);
      break;
  }
  sockets.push(socket('bnc',width-66,80,94,132,'ANT A','antenna-A','antenna'));
  return { name:'Rear panel', width, height:152, sockets }; // design-exception: Scaled full and half rack receiver dimensions.
}

export function triadFace(unit: SignalUnit): TerminalLayout | undefined {
  if (unit.part) return;
  switch (unit.label) {
    case 'Triad TS-PAMP4-125-V2': return powerAmp(4);
    case 'Triad TS-PAMP8-125-V2': return powerAmp(8);
    case 'Triad TS-AMS8-V2': return matrix(8);
    case 'Triad TS-AMS16': return matrix(16);
    case 'Triad TS-SA1-200': return streamingAmp();
    case 'Shure BLX4R': return shure('BLX4R');
    case 'Shure SLXD4': return shure('SLXD4');
    case 'Shure SLXD4D': return shure('SLXD4D');
    case 'Shure SLXD4D+': return shure('SLXD4D+');
  }
}
