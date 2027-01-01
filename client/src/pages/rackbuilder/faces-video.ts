import type { SignalUnit } from '@shared/signal-types';
import { socket, type Socket, type TerminalLayout } from './terminal-parts';

// Coordinates are in the manufacturer's connector-side view. Front details
// appear on the left of a split drawing. Each RCA L/R pair is one target.
function panel(width:number, height:number, sockets:Socket[], name='Rear panel', split?:number): TerminalLayout {
  return {width,height,sockets,name,split};
}

// Binary B-660-MTRX guides §4.2. 4x4 has vertical RCA pairs and an IR jack.
// The 8x8 puts L/R side by side and adds balanced outputs at 7 and 8.
function binaryMatrix(eight:boolean) {
  const sockets: Socket[] = eight ? [
    socket('iec-v',45,55,73,99,'AC'),
    socket('rj45',115,29,49,51,'LAN'),
    socket('serial',160,29,40,51,'RS-232','serial','serial'),
  ] : [
    socket('iec-v',45,53,73,97,'AC'),
    socket('rj45',355,31,58,56,'LAN'),
    socket('rj45',414,31,58,56,'RS-232','serial','serial'),
    socket('ir',951,68,62,60,'IR IN','ir-in','ir'),
  ];
  for (let i=0; i<(eight ? 8 : 4); i++) {
    const n = i+1;
    sockets.push(
      socket('hdmi',110+i*54,80,53,47,'IN '+n,'hdmi-in-'+n,'hdmi'),
      socket('hdmi',(eight?555:538)+i*54,80,53,47,'OUT '+n,'hdmi-out-'+n,'hdmi'),
    );
    if (eight) {
      const x = i<6 ? 227+i*78 : 717+(i-6)*145;
      sockets.push(socket('line',x,30,76,51,'L '+n+' R','audio-'+n,'analog'));
      if (i>=6) sockets.push(socket('block5',x+66,30,54,51,'BAL '+n,'balanced-'+n,'balanced'));
    } else sockets.push(socket('stereo',778+i*34,52,33,77,'OUT '+n,'audio-'+n,'analog'));
  }
  if (!eight) return panel(990,108,sockets);
  return panel(1100,108,[
    socket('ir-window',53,54,95,92,'FRONT IR','ir-in','ir'),
    ...sockets.map(s=>({...s,x:s.x+110})),
  ],'Front IR detail and rear panel',105);
}

// AVPro Global AC-MV-41 rear product view. Each numbered section has
// its own stereo input and balanced output, above HDMI IN and LOOP OUT.
function multiview() {
  const sockets: Socket[] = [];
  for (let i=0; i<4; i++) {
    const n = i+1, x = 83+i*232;
    sockets.push(
      socket('line',x,34,104,62,'IN '+n,i ? 'audio-in-'+n : 'audio-in','analog'),
      socket('block5',x+110,34,98,62,'AUDIO '+n,'audio-loop-'+n,'balanced'),
      socket('hdmi',x,102,105,66,'IN '+n,'hdmi-in-'+n,'hdmi'),
      socket('hdmi',x+110,102,105,66,'LOOP '+n,'loop-'+n,'hdmi'),
    );
  }
  sockets.push(
    socket('block5',985,34,84,62,'MIX','audio-out','balanced'),
    socket('optical',1057,34,54,62,'SPDIF','optical-out','optical'),
    socket('hdmi',1049,102,90,66,'MULTI','hdmi-out-1','hdmi'),
    socket('serial',1114,34,56,62,'RS-232','serial','serial'),
    socket('rj45',1187,34,73,62,'LAN'),
    socket('usb-c',1120,102,51,48,'CTRL'),socket('dc',1187,102,62,66,'12V'),
  );
  return panel(1345,138,sockets);
}

// MC-TX1-RACK spec p.3. The stream target identifies its encoder, while
// Ethernet cable assignments still belong to the network planner.
function maxColor() {
  const sockets: Socket[] = [];
  for (let i=0; i<3; i++) {
    const x = 103+i*385, n = i+1, group = 'ABC'[i];
    sockets.push(
      socket('rj45',x,68,77,84,group+' IP','stream-'+n,'avip'),
      socket('hdmi',x+77,74,75,69,group+' IN','hdmi-in-'+n,'hdmi'),
      socket('input',x+161,74,44,72,'AUDIO','audio-'+n,'analog'),
      socket('input',x+206,74,44,72,'IR','ir-'+n,'ir'),
      socket('input',x+251,74,44,72,'RS232','serial-'+n,'serial'),
    );
  }
  return panel(1200,121,sockets);
}

// OREI UHD48-EX230-K p.7 and UHD44-EXB400R-K p.9.
// Both sandwich the inputs between output pairs, in different banks.
function oreiMatrix(hdbt:boolean) {
  const sockets: Socket[] = hdbt ? [
    socket('rj45',1138,123,75,73,'TCP/IP'),
    socket('db9',1235,123,109,73,'RS-232','serial','serial'),
    socket('iec',1435,93,131,130,'AC IN'),
  ] : [
    socket('rj45',141,94,120,133,'TCP/IP'),
    socket('serial',250,110,96,112,'RS-232','serial','serial'),
    socket('dc',1780,95,102,108,'12V'),
  ];
  if (hdbt) {
    for (let i=0; i<5; i++) {
      const label = i===4 ? 'ALL' : String(i+1);
      sockets.push(
        socket('ir',226+i*44,42,43,70,'IN '+label,'ir-in-'+(i+1),'ir'),
        socket('ir',447+i*44,42,43,70,'OUT '+label,'ir-out-'+(i+1),'ir'),
      );
    }
  }
  for (let i=0; i<4; i++) {
    const n = i+1, x = (hdbt ? [127,274,716,863] : [335,684,1197,1546])[i];
    const y = hdbt ? 123 : 95, w = hdbt ? 62 : 73, h = hdbt ? 79 : 148;
    sockets.push(
      socket('hdmi-v',(hdbt ? 421+i*74 : 891+i*76),y,w,h,'IN '+n,'hdmi-in-'+n,'hdmi'),
      socket('hdmi-v',x,y,w,h,'OUT '+n,'hdmi-out-'+n,'hdmi'),
      socket('rj45',x+(hdbt?73:107),y,hdbt?79:122,h,(hdbt?'HDBT ':'CAT ')+n,'cat-out-'+n,'hdmiCat'),
    );
    if (hdbt) {
      sockets.push(
        socket('ir',716+i*147,42,60,70,'COAX '+n,'coax-'+n,'coax'),
        socket('block5',789+i*147,42,84,70,'BAL '+n,'balanced-'+n,'balanced'),
      );
    } else sockets.push(socket('ir',[550,615,1412,1478][i],114,62,92,'IR '+n,'ir-out-'+n,'ir'));
  }
  return hdbt ? panel(1620,166,sockets) : panel(1850,198,sockets);
}

function oreiReceiver(hdbt:boolean) {
  if (hdbt) return panel(730,96,[
    socket('dc',73,48,89,89,'24V'),
    socket('rj45',198,48,112,89,'HDBT IN','cat-in-1','hdmiCat'),
    socket('hdmi',328,48,116,89,'HDMI OUT','hdmi-out-1','hdmi'),
    socket('ir',446,48,87,89,'AUDIO','audio-out','analog'),
    socket('ir',541,48,61,89,'IR IN','ir-in','ir'),
    socket('ir',604,48,61,89,'IR OUT','ir-out','ir'),
    socket('serial',678,48,83,89,'RS-232','serial','serial'),
  ]);
  return panel(685,105,[
    socket('hdmi',87,52,130,96,'HDMI OUT','hdmi-out-1','hdmi'),
    socket('rj45',433,52,106,96,'CAT IN','cat-in-1','hdmiCat'),
    socket('ir',570,52,63,96,'IR IN','ir-in','ir'),
    socket('dc',634,52,64,96,'12V'),
  ],'HDMI end and CAT end',343);
}

// CP4 quick start and physical description. The second LAN socket in
// the common drawing belongs only to CP4N. The I/O bank has one shared G.
function cp4() {
  // The rear connectors wrap onto a second detail row after the IR
  // bank to keep single Versiport pins distinguishable on a phone.
  const sockets: Socket[] = [
    socket('usb-b',68,112,111,139,'FRONT USB','console','usb'),
    socket('pin',863,50,37,79,'G'),
    socket('block5',249,155,147,95,'COM 1','com-1','serial'),
    socket('serial',398,155,114,95,'COM 2','com-2','serial'),
    socket('serial',518,155,114,95,'COM 3','com-3','serial'),
    socket('usb-a',732,155,111,95,'USB','usb','usb'),
    socket('rj45',868,155,107,95,'LAN'),
    socket('block4',1091,155,123,95,'NET','cresnet','other'),
    socket('dc',1210,155,96,95,'24V'),
  ];
  for (let i=0; i<8; i++) {
    const n = i+1;
    const dx = 46*i+(i>=4?12:0);
    sockets.push(
      socket('phoenix',189+dx,50,46,79,'R'+n,'relay-'+n,'relay'),
      socket('pin',567+i*37,50,37,79,'IO'+n,'io-'+n,'other'),
      socket('phoenix',919+dx,50,46,79,'IR'+n,'ir-'+n,'ir',['ttl-'+n]),
    );
  }
  return panel(1293,213,sockets,'Front USB and rear connectors in two rows',144);
}

// Barco C-10 and C-10 Gen2, installation guides §2.1. The front and
// rear are identical across revisions. Do not infer USB-C video support.
function clickShare() {
  return panel(826,112,[
    socket('usb-a',115,56,120,96,'USB-A','usb-a','usb'),
    socket('usb-c',199,56,45,96,'USB-C','usb-c','usb'),
    socket('dc',487,56,91,96,'DC'),
    socket('hdmi',579,56,89,96,'HDMI OUT','hdmi-out-1','hdmi'),
    socket('rj45',680,56,108,96,'LAN'),
  ],'Front USB and rear HDMI output',414);
}

// ASUS NUC13AN TPS figs. 3–4 and GMKtec G5S connector illustration.
// Both mini PCs have two identical front hosts, numbered from the left.
// The ASUS layout puts each Thunderbolt socket directly above its HDMI.
function computer(nuc:boolean) {
  const sockets: Socket[] = [
    socket('usb-a',nuc ? 188 : 278,88,90,87,'USB 1','usb-front-1','usb'),
    socket('usb-a',nuc ? 281 : 426,88,90,87,'USB 2','usb-front-2','usb'),
    socket('ir',nuc ? 367 : 686,nuc ? 88 : 123,76,76,nuc?'HEADSET':'AUDIO','headset','analog'),
  ];
  if (nuc) {
    sockets.push(
      socket('dc',629,111,77,94,'DC'),
      socket('rj45',828,86,94,102,'LAN'),
      socket('usb-a',932,46,91,70,'USB 3.2','usb-rear','usb'),
      socket('usb-a',932,117,91,70,'USB 2.0','usb-rear-2','usb'),
    );
  } else {
    sockets.push(
      socket('usb-c',686,46,93,70,'POWER'),
      socket('rj45',827,123,108,75,'LAN'),
      socket('usb-a',1002,123,112,75,'USB','usb-rear','usb'),
    );
  }
  for (let i=0; i<2; i++) {
    const x = nuc ? 724+i*324 : 827+i*175, n = i+1;
    sockets.push(socket('hdmi',x,nuc?117:46,108,70,'HDMI '+n,'hdmi-'+n,'hdmi'));
    if (nuc) sockets.push(socket('usb-c',x,46,108,70,'TB '+n,'tb-'+n,'usb',['dp-'+n]));
  }
  return panel(1120,171,sockets,'Front and rear panels',557);
}

export function videoFace(unit:SignalUnit): TerminalLayout | undefined {
  if (unit.part) {
    for (const model of ['UHD44-EXB400R-K','UHD48-EX230-K']) {
      const hdbt = model==='UHD44-EXB400R-K';
      if (unit.part==='tx' && unit.label==='OREI '+model+' · Matrix') return oreiMatrix(hdbt);
      const receiver = /^rx([1-4])$/.exec(unit.part);
      if (receiver && unit.label==='Receiver '+receiver[1]+' · OREI '+model) return oreiReceiver(hdbt);
    }
    return undefined;
  }
  switch (unit.label) {
    case 'Binary B-660-MTRX-4x4': return binaryMatrix(false);
    case 'Binary B-660-MTRX-8x8':
      // Legacy profiles incorrectly reported a rear 3.5 mm IR jack.
      return unit.ports.some(p=>p.id==='ir-in' && p.face==='front') ? binaryMatrix(true) : undefined;
    case 'AVPro Edge AC-MV-41': return multiview();
    case 'Just Add Power MC-TX1-RACK': return maxColor();
    case 'Crestron CP4': return cp4();
    case 'Barco ClickShare C-10': return clickShare();
    case 'ASUS NUC13ANHi5': return computer(true);
    case 'GMKtec G5S': return computer(false);
    case 'Global Caché iTach IP2IR':
      // The manufacturer image does not print connector numbers.
      return panel(482,94,[1,2,3].map(n =>
        socket('ir',80+(n-1)*161,47,150,90,'IR '+n,'ir-'+n,'ir',['sensor-'+n])),
      'Connector guide · positions unverified');
  }
}
