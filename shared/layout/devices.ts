// Layout's ProTech device icon registry (LAY-10). Keep type IDs stable for saved plans.
// Each icon is drawn from simple primitives so the same definition renders
// on screen (SVG) and in exported PDFs (pdf-lib). Sizes are in "icon units":
// 1 unit = the project's base icon size (a fraction of the page width).

export type Shape = 'circle' | 'box' | 'wide' | 'hex' | 'camera' | 'bar' | 'half' | 'diamond' | 'portrait' | 'soundbar' | 'outlet' | 'media_box'

export interface DeviceDef {
  type: string
  name: string // legend text
  code: string // letters inside the icon
  shape: Shape
  color: string // stroke + text color (hex)
  fill?: string // optional fill (defaults to white)
  category: 'Audio' | 'Video' | 'Network' | 'Control' | 'Security' | 'Lighting & Shades' | 'Electrical' | 'Other'
}

export const DEVICES: DeviceDef[] = [
  // Audio
  { type: 'ceiling_speaker', name: 'In-Ceiling Speaker', code: 'S', shape: 'circle', color: '#3f5fac', category: 'Audio' },
  { type: 'wall_speaker', name: 'In-Wall Speaker', code: 'S', shape: 'portrait', color: '#f2d820', category: 'Audio' },
  { type: 'wall_sub', name: 'In-Wall Subwoofer', code: 'SW', shape: 'box', color: '#ee2525', category: 'Audio' },
  { type: 'wireless_sub', name: 'Wireless Subwoofer', code: 'WS', shape: 'box', color: '#ee2525', category: 'Audio' },
  { type: 'outdoor_speaker', name: 'Outdoor Speaker', code: 'OS', shape: 'box', color: '#bc478c', category: 'Audio' },
  { type: 'landscape_speaker', name: 'Landscape Speaker', code: 'LS', shape: 'half', color: '#bc478c', category: 'Audio' },
  // Video
  { type: 'tv', name: 'TV', code: 'TV', shape: 'wide', color: '#f36d21', category: 'Video' },
  { type: 'soundbar', name: 'Soundbar', code: 'SB', shape: 'soundbar', color: '#378955', category: 'Video' },
  { type: 'wireless_soundbar', name: 'Wireless Soundbar', code: 'WSB', shape: 'soundbar', color: '#378955', category: 'Video' },
  { type: 'projector', name: 'Projector', code: 'PJ', shape: 'box', color: '#f36d21', category: 'Video' },
  { type: 'screen', name: 'Projection Screen', code: '', shape: 'bar', color: '#f36d21', category: 'Video' },
  // Network
  { type: 'ap', name: 'Wireless Access Point', code: 'AP', shape: 'circle', color: '#79c47a', category: 'Network' },
  { type: 'outdoor_ap', name: 'Outdoor Access Point', code: 'OAP', shape: 'circle', color: '#368b62', category: 'Network' },
  { type: 'data_jack', name: 'Data Jack', code: 'D', shape: 'box', color: '#3e5ba9', category: 'Network' },
  { type: 'rack', name: 'Rack', code: 'R', shape: 'box', color: '#5c6b7b', category: 'Network' },
  // Control
  { type: 'touchscreen', name: 'Touchscreen', code: 'TS', shape: 'wide', color: '#57c9e9', category: 'Control' },
  { type: 'tabletop_ts', name: 'Tabletop Touchscreen', code: 'TT', shape: 'wide', color: '#57c9e9', category: 'Control' },
  { type: 'keypad', name: 'Keypad', code: 'KP', shape: 'portrait', color: '#20839d', category: 'Control' },
  { type: 'voice_mic', name: 'Voice Microphone', code: 'M', shape: 'circle', color: '#bc478c', category: 'Control' },
  // Security
  { type: 'camera', name: 'IP Security Camera', code: '', shape: 'camera', color: '#597bbc', category: 'Security' },
  { type: 'doorbell', name: 'Video Doorbell', code: 'DB', shape: 'hex', color: '#7e51a1', category: 'Security' },
  { type: 'smart_lock', name: 'Smart Lock', code: 'L', shape: 'hex', color: '#526179', category: 'Security' },
  { type: 'alarm_panel', name: 'Alarm Panel', code: 'AL', shape: 'box', color: '#c44049', category: 'Security' },
  { type: 'alarm_repeater', name: 'Alarm Repeater', code: 'AR', shape: 'box', color: '#c44049', category: 'Security' },
  { type: 'smoke_co', name: 'Standard Smoke/CO Detector', code: 'SD', shape: 'circle', color: '#c44049', category: 'Security' },
  { type: 'smoke_co_monitored', name: 'Alarm-Monitored Smoke/CO Detector', code: 'MD', shape: 'circle', color: '#c44049', category: 'Security' },
  { type: 'glass_break', name: 'Glass Break Sensor', code: 'GB', shape: 'diamond', color: '#c44049', category: 'Security' },
  { type: 'flood', name: 'Flood Detector', code: 'FD', shape: 'diamond', color: '#287eac', category: 'Security' },
  { type: 'door_sensor', name: 'Door / Window Sensor', code: 'DS', shape: 'diamond', color: '#7e51a1', category: 'Security' },
  { type: 'motion', name: 'Motion Sensor', code: 'MS', shape: 'diamond', color: '#7e51a1', category: 'Security' },
  // Lighting & shades
  { type: 'shade', name: 'Motorized Shade', code: '', shape: 'bar', color: '#bc478c', category: 'Lighting & Shades' },
  { type: 'lighting_keypad', name: 'Lighting Keypad', code: 'LK', shape: 'portrait', color: '#b87a27', category: 'Lighting & Shades' },
  { type: 'dimmer', name: 'Smart Dimmer', code: 'DM', shape: 'portrait', color: '#b87a27', category: 'Lighting & Shades' },
  { type: 'lighting_processor', name: 'Lighting Processor', code: 'LP', shape: 'box', color: '#b87a27', category: 'Lighting & Shades' },
  // Electrical
  { type: 'outlet', name: 'Outlet / Wall Plate', code: '', shape: 'outlet', color: '#9c4c12', category: 'Electrical' },
  { type: 'media_box', name: 'Wall Box', code: '', shape: 'media_box', color: '#376b96', category: 'Electrical' },
]

export const DEVICE_MAP: Record<string, DeviceDef> = Object.fromEntries(DEVICES.map((d) => [d.type, d]))

export const CATEGORIES = ['Audio', 'Video', 'Network', 'Control', 'Security', 'Lighting & Shades', 'Electrical', 'Other'] as const

// Illustrator template dimensions in points. The square's centerline is one icon unit.
// Footprints include the stroke so previews, selection handles and exports agree.
export const TEMPLATE_UNIT = 27.886
export const ICON_STROKE = 2 / TEMPLATE_UNIT

export function shapeSize(shape: Shape, code: string): [number, number] {
  const framed = (w: number, h: number): [number, number] => [w / TEMPLATE_UNIT + ICON_STROKE, h / TEMPLATE_UNIT + ICON_STROKE]
  switch (shape) {
    case 'outlet':
      return [1, 1]
    case 'media_box':
      return [1, 1.3]
    case 'circle': {
      const diameter = code.length > 2 ? 34 : 26.803
      return framed(diameter, diameter)
    }
    case 'box':
      return framed(TEMPLATE_UNIT, TEMPLATE_UNIT)
    case 'portrait':
      return framed(20.714, TEMPLATE_UNIT)
    case 'wide':
      return framed(35.651, 20.714)
    case 'soundbar':
      return framed(48, 15)
    case 'bar':
      return [2.5, 0.22]
    case 'hex':
      return framed(31.769, 27.513)
    case 'camera': {
      const w = 31.097 / TEMPLATE_UNIT
      return [w, w * 202 / 256]
    }
    case 'half':
      return [1.32, 0.8]
    case 'diamond':
      return [1.5, 1.5]
  }
}

/** Base icon size in PDF points for a page of the given width. Matches ProTech's
 * hand-made plans (icon diameter ~1/55 of the sheet width), capped at ~0.4" printed
 * so large-format sheets don't get oversized icons. */
export function baseIconPt(pageWidthPt: number, iconScale: number) {
  return Math.min(pageWidthPt / 55, 30) * iconScale
}
