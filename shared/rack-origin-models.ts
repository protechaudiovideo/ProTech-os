import { reference } from './rack-models';

// The product galleries for some two-channel models show a different chassis.
// Use the series sheets, pages 1 and 3–6, for the exact channel count and fit.
const one = 'https://docs.originacoustics.com/wp-content/uploads/2025/08/OriginPRO_1RU-Amps_2-4-8-Channels-Datasheet_08-28-25.pdf';
const two = 'https://originpro.com/wp-content/uploads/2025/02/2RU_OriginPRO_Datasheets-8-channel_02-14-25.pdf';

function pro(model: string, channels: number, watts: number, depthIn: number, weightLb: number, stock?: string) {
  const tall = model.startsWith('PROA1000') || model.startsWith('PROA1200');
  const dante = model.endsWith('D');
  const rating = model.slice(4, model.indexOf('.'));
  const label = model + ' ' + channels + '-Channel ';
  const name = label + rating + (dante ? 'W Amp w/ Dante™ Compatibility' : model === 'PROA1000.4' ? ' Watt Amplifier' : 'W Amplifier');
  const aliases = [name, name + ' ' + model, label + (dante ? 'Dante ' : '') + 'Amplifier (' + Number(rating).toLocaleString('en-US') + ' W)'];
  if (stock) aliases.push(stock, model + ' ' + stock);
  const mount = !tall && channels < 8 ? 'Half-width chassis shown with included single-unit rack ears. ' : '';
  const caution = !tall && channels === 4 ? 'Allow 12.6 in per the 2025 datasheet. The product page lists a shorter depth. ' : '';
  return reference('Origin Acoustics', model, 'amplification',
    { ru: tall ? 2 : 1, depthIn, weightLb, watts, networkPorts: dante ? 2 : 1 },
    aliases, tall ? two : one, mount + caution + channels + ' low-impedance channels.' + (dante ? ' Separate Dante and control ports.' : ''));
}

export const originModels = [
  pro('PROA125.1', 2, 75, 8.4, 4.4),
  pro('PROA125.2', 4, 75, 12.6, 6.2, '1588447'),
  pro('PROA125.4', 8, 150, 12.59, 7.8),
  pro('PROA250.2', 4, 150, 12.6, 6.2),
  pro('PROA250.4', 8, 300, 12.59, 7.8),
  pro('PROA1000.1', 2, 350, 13.1, 13),
  pro('PROA1000.1D', 2, 350, 13.1, 13),
  pro('PROA1000.2', 4, 700, 13.1, 16.3),
  pro('PROA1000.4', 8, 1400, 16.3, 25.6),
  pro('PROA1200.1', 2, 350, 13.1, 13, '1588466'),
  pro('PROA1200.2', 4, 700, 13.1, 16.3, '1588467'),
  reference('Origin Acoustics', 'A1650', 'amplification', { ru: 1, watts: 252 },
    ['OA-A1650', 'A1650 OA-A1650', 'A1650 16-Channel Home Audio Amplifier'], 'https://originacoustics.com/residential_amps/',
    'Consumption specified at one-eighth power, all channels driven into 8 ohms.'),
  reference('Origin Acoustics', 'SUBA150', 'amplification', { ru: 1, depthIn: 8.9 },
    ['SUBA-150', 'SUBA150 Amplifier', 'SUBA150 Amplifier SUBA150', 'SUBA150 150 W Subwoofer Amplifier'],
    'https://originacoustics.com/product/suba150-amplifier/', 'Depth includes rear speaker connectors.'),
];
