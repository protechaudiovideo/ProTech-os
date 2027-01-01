// Shared flat artwork for the builder and its server-rendered PDF. Keep browser controls outside this module.
import type { DeviceSpec } from '@shared/rackbuilder-rules';
import { rackArtModel } from '@shared/rack-art';
import { matrixArt } from './MatrixEquipmentArt';
import { studioMixerArt } from './StudioMixerArt';
import { modemArt } from './ModemArt';
import { interfaceArt } from './InterfaceArt';
import { playerArt } from './PlayerArt';
import { networkArt } from './NetworkArt';
import { switchArt } from './SwitchArt';
import { receiverArt } from './ReceiverArt';
import { powerArt } from './PowerArt';
import { audioArt } from './AudioArt';
import { processorArt } from './ProcessorArt';
import { gatewayArt } from './GatewayArt';
import { wirelessArt } from './WirelessArt';
import { originArt } from './OriginArt';
import { kommanderArt } from './KommanderArt';
import { MountedArt } from './MountedArt';
import { specialArt } from './SpecialArt';
import { RackPanelArt } from './RackPanelArt';
import { sourceDetailsArt } from './SourceDetailsArt';
import { sourceFront } from './SourceArt';
import { compactFront } from './CompactEquipmentArt';

type Face = 'front' | 'rear';
export type ArtDevice = Pick<DeviceSpec, 'model' | 'manufacturer' | 'ru'> &
  Partial<Pick<DeviceSpec, 'category' | 'width' | 'networkPorts' | 'outletCount'>> & { artworkUrl?: string | null };

export function EquipmentFigure({ device, face, mounted }: { device: ArtDevice; face: Face; mounted?: boolean }) {
  // Keep the actual dimensions, port counts and placement. Normalize only identity.
  const model = rackArtModel(device);
  if (model) device = { ...device, manufacturer: model.manufacturer, model: model.model };
  const detailed = MountedArt({ device, face, mounted })
    ?? networkArt(device, face)
    ?? switchArt(device, face)
    ?? receiverArt(device, face)
    ?? powerArt(device, face)
    ?? audioArt(device, face)
    ?? processorArt(device, face)
    ?? gatewayArt(device, face)
    ?? wirelessArt(device, face)
    ?? originArt(device, face)
    ?? kommanderArt(device, face)
    ?? sourceDetailsArt(device, face)
    ?? matrixArt(device, face)
    ?? studioMixerArt(device, face)
    ?? modemArt(device, face)
    ?? interfaceArt(device, face)
    ?? playerArt(device, face)
    ?? specialArt(device, face);
  if (detailed) return detailed;
  const compact = compactFront(device,face==='rear') ?? (face==='front' && sourceFront(device));
  if (compact) return compact;
  return <RackPanelArt device={device} face={face} />;
}
